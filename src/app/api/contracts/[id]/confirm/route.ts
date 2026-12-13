import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { expireContractIfOverdue, voidContractAndReleaseDemand } from "@/lib/contract/expire";
import { stageAmounts, type StagePlanItem } from "@/base/stages/plan";
import { writeSystemEvent } from "@/lib/chat/system-event";
import { buildContractMarkdownFromTerms, type SmartTerms } from "@/lib/contract-builder";

/**
 * POST /api/contracts/[id]/confirm（3B Task3 · 确认锁定 / 拒绝作废）
 * body: { action: "confirm" | "reject" | "keep" }
 * - DRAFT：需求方确认直接锁定；服务方确认先落戳，双戳齐才锁定；任一方拒绝作废。
 * - PENDING_COUNTERPARTY_CONFIRM：必须非修改方操作（修改方自确/自拒 409）；
 *   同意 → LOCKED 且 terms.arbitrationAgreement=true；拒绝 → 作废+需求释放回 OPEN；
 *   keep（8A 保持原约）→ 按 terms_diff.before 还原原条款后 LOCKED，不作废不释放。
 */
export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown };
  const action =
    body.action === "reject" ? "reject" : body.action === "confirm" ? "confirm" : body.action === "keep" ? "keep" : null;
  if (!action) {
    return NextResponse.json({ error: "action 须为 confirm|reject|keep" }, { status: 400 });
  }

  const svc = getServiceClient();
  const { data: contract } = await svc.from("contracts").select("*").eq("id", contractId).single();
  if (!contract) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  const c = contract as Record<string, unknown> & {
    id: string;
    customer_id?: string | null; provider_id?: string | null;
    fund_status?: string | null; negotiation_status?: string | null;
    modified_by?: string | null; terms?: string | null; terms_diff?: unknown;
    amount?: unknown;
    agreed_by_customer_at?: string | null; agreed_by_provider_at?: string | null;
    payment_deadline?: string | null;
  };
  const isCustomer = c.customer_id === user.id;
  const isProvider = c.provider_id === user.id;
  if (!isCustomer && !isProvider) {
    return NextResponse.json({ error: "仅合同当事双方可确认" }, { status: 403 });
  }

  if (await expireContractIfOverdue(svc, c)) {
    return NextResponse.json({ error: "CONTRACT_EXPIRED", message: "合同已超时作废" }, { status: 409 });
  }
  if (c.fund_status !== "PENDING_HELD") {
    return NextResponse.json({ error: "合同不在待付款状态" }, { status: 409 });
  }

  const status = c.negotiation_status ?? "NONE";
  const nowIso = new Date().toISOString();

  if (status === "PENDING_COUNTERPARTY_CONFIRM") {
    if (c.modified_by && c.modified_by === user.id) {
      return NextResponse.json(
        { error: "MODIFIER_CANNOT_CONFIRM", message: "修改约定发起方不可自行确认，须由对方确认" },
        { status: 409 },
      );
    }
    if (action === "reject") {
      const voided = await voidContractAndReleaseDemand(
        svc, c, "协议修改被拒绝", "对方拒绝了本次修改约定，合同已作废，需求已退回大厅重新匹配。",
      );
      return NextResponse.json({ ok: true, voided, negotiationStatus: "VOIDED" });
    }
    if (action === "keep") {
      // 8A 保持原约：按 terms_diff.before 逐项还原原条款与金额，合同不作废、不释放，直接锁定。
      let termsObj: Record<string, unknown> = {};
      try {
        termsObj = c.terms ? (JSON.parse(c.terms) as Record<string, unknown>) : {};
      } catch {
        termsObj = {};
      }
      const diffs = Array.isArray(c.terms_diff)
        ? (c.terms_diff as Array<{ field: string; before: unknown }>)
        : [];
      let restoredAmount = Number(termsObj.amountYuan ?? c.amount ?? 0) || 0;
      for (const d of diffs) {
        if (d.field === "amountYuan" && typeof d.before === "number") {
          termsObj.amountYuan = d.before;
          restoredAmount = d.before;
        } else if (d.field === "startsAt") {
          if (d.before == null) delete termsObj.startsAt;
          else termsObj.startsAt = d.before;
        } else if (d.field === "stages") {
          if (Array.isArray(d.before)) termsObj.stages = d.before.map((s) => ({ ...(s as Record<string, unknown>) }));
          else delete termsObj.stages;
        } else if (d.field === "customNotes") {
          if (d.before == null) delete termsObj.customNotes;
          else termsObj.customNotes = d.before;
        }
      }
      termsObj.arbitrationAgreement = true;
      const restoredStages = (Array.isArray(termsObj.stages) ? termsObj.stages : []) as StagePlanItem[];
      const amounts = restoredStages.length > 0 ? stageAmounts(restoredAmount, restoredStages) : [];
      if (restoredStages.length > 0) {
        termsObj.stages = restoredStages.map((s, i) => ({ ...s, amountYuan: amounts[i] ?? 0 }));
      }
      const { data: updated, error: updErr } = await svc
        .from("contracts")
        .update({
          terms: JSON.stringify(termsObj),
          amount: restoredAmount,
          contract_doc_markdown: buildContractMarkdownFromTerms(termsObj as unknown as SmartTerms, null),
          terms_diff: [],
          negotiation_status: "LOCKED",
          ...(isCustomer ? { agreed_by_customer_at: nowIso } : { agreed_by_provider_at: nowIso }),
        })
        .eq("id", contractId)
        .eq("negotiation_status", "PENDING_COUNTERPARTY_CONFIRM")
        .select("id");
      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });
      if (!updated || (updated as unknown[]).length === 0) {
        return NextResponse.json({ error: "状态已变更，请刷新后重试" }, { status: 409 });
      }
      // 分期行同步还原（协商仅 PENDING_HELD，行必全 PENDING；行数不变原地更新，变化才删建）。
      if (restoredStages.length > 0) {
        try {
          const { data: existingRows } = await svc
            .from("milestone_schedules")
            .select("id, step_number, status")
            .eq("contract_id", contractId)
            .order("step_number", { ascending: true });
          const rows = (existingRows ?? []) as Array<{ id: string; step_number: number; status: string }>;
          const allPending = rows.every((r) => r.status === "PENDING");
          if (allPending && rows.length === restoredStages.length) {
            for (let i = 0; i < rows.length; i++) {
              await svc
                .from("milestone_schedules")
                .update({ title: restoredStages[i].title, amount: amounts[i] ?? 0 })
                .eq("id", rows[i].id);
            }
          } else if (allPending && rows.length > 0) {
            await svc.from("milestone_schedules").delete().eq("contract_id", contractId);
            await svc.from("milestone_schedules").insert(
              restoredStages.map((s, i) => ({
                contract_id: contractId,
                title: s.title,
                amount: amounts[i] ?? 0,
                step_number: i + 1,
                status: "PENDING",
                sla_hours: 48,
              })),
            );
          }
        } catch (resyncErr) {
          console.error("[contracts/confirm keep] milestone resync failed:", resyncErr);
        }
      }
      await writeSystemEvent(contractId, "修改约定已保持原约，协议条款锁定。", svc);
      return NextResponse.json({ ok: true, locked: true, keptOriginal: true, negotiationStatus: "LOCKED" });
    }
    let termsObj: Record<string, unknown> = {};
    try {
      termsObj = c.terms ? (JSON.parse(c.terms) as Record<string, unknown>) : {};
    } catch { /* 坏 JSON 按空条款锁定（mardown 列仍可读） */ }
    termsObj.arbitrationAgreement = true;
    const { data: updated, error: updErr } = await svc
      .from("contracts")
      .update({
        terms: JSON.stringify(termsObj),
        contract_doc_markdown: buildContractMarkdownFromTerms(termsObj as unknown as SmartTerms, null),
        negotiation_status: "LOCKED",
        ...(isCustomer ? { agreed_by_customer_at: nowIso } : { agreed_by_provider_at: nowIso }),
      })
      .eq("id", contractId)
      .eq("negotiation_status", "PENDING_COUNTERPARTY_CONFIRM")
      .select("id");
    if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });
    if (!updated || (updated as unknown[]).length === 0) {
      return NextResponse.json({ error: "状态已变更，请刷新后重试" }, { status: 409 });
    }
    await writeSystemEvent(contractId, "修改约定已同意，协议条款锁定。", svc);
    return NextResponse.json({ ok: true, locked: true, negotiationStatus: "LOCKED" });
  }

  if (status === "DRAFT") {
    if (action === "reject") {
      const voided = await voidContractAndReleaseDemand(
        svc, c, "协议被拒绝", "对方拒绝了本协议，合同已作废，需求已释放回大厅。",
      );
      return NextResponse.json({ ok: true, voided, negotiationStatus: "VOIDED" });
    }
    const stampField = isCustomer ? "agreed_by_customer_at" : "agreed_by_provider_at";
    const otherStamped = isCustomer ? !!c.agreed_by_provider_at : !!c.agreed_by_customer_at;
    const willLock = isCustomer || otherStamped;
    let termsUpdate: Record<string, unknown> = {};
    if (willLock) {
      let termsObj: Record<string, unknown> = {};
      try {
        termsObj = c.terms ? (JSON.parse(c.terms) as Record<string, unknown>) : {};
      } catch { /* 同上 */ }
      termsObj.arbitrationAgreement = true;
      termsUpdate = {
        terms: JSON.stringify(termsObj),
        contract_doc_markdown: buildContractMarkdownFromTerms(termsObj as unknown as SmartTerms, null),
        negotiation_status: "LOCKED",
      };
    }
    const { data: updated, error: updErr } = await svc
      .from("contracts")
      .update({ ...termsUpdate, [stampField]: nowIso })
      .eq("id", contractId)
      .eq("negotiation_status", "DRAFT")
      .select("id");
    if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });
    if (!updated || (updated as unknown[]).length === 0) {
      return NextResponse.json({ error: "状态已变更，请刷新后重试" }, { status: 409 });
    }
    if (willLock) {
      await writeSystemEvent(contractId, "双方已确认协议，条款锁定。", svc);
    }
    return NextResponse.json({
      ok: true,
      locked: willLock,
      negotiationStatus: willLock ? "LOCKED" : "DRAFT",
    });
  }

  return NextResponse.json({ error: "当前协商状态不可确认" }, { status: 409 });
});
