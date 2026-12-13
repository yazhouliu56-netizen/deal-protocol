import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { expireContractIfOverdue } from "@/lib/contract/expire";
import { computeTermsDiff } from "@/base/order/negotiation-diff";
import { checkTextsCompliance, collectStrings, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { stageAmounts, validateStagePlan, type StagePlanItem } from "@/base/stages/plan";

/**
 * POST /api/contracts/[id]/negotiate（3B Task3 · 付款前最多微调 1 次）
 * 铁律：仅 PENDING_HELD + negotiation_round===0 + 未过期时可调；逐项计算
 * terms_diff 落库，置 PENDING_COUNTERPARTY_CONFIRM 并通知另一方。
 */
export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();

  const { data: contract } = await svc.from("contracts").select("*").eq("id", contractId).single();
  if (!contract) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  const c = contract as Record<string, unknown> & {
    id: string;
    customer_id?: string | null; provider_id?: string | null;
    fund_status?: string | null; negotiation_status?: string | null;
    negotiation_round?: number | null; terms?: string | null; amount?: unknown;
    payment_deadline?: string | null;
  };
  const isCustomer = c.customer_id === user.id;
  const isProvider = c.provider_id === user.id;
  if (!isCustomer && !isProvider) {
    return NextResponse.json({ error: "仅合同当事双方可协商" }, { status: 403 });
  }

  if (await expireContractIfOverdue(svc, c)) {
    return NextResponse.json({ error: "CONTRACT_EXPIRED", message: "合同已超时作废" }, { status: 409 });
  }
  if (c.fund_status !== "PENDING_HELD") {
    return NextResponse.json({ error: "合同不在待付款状态，不可微调" }, { status: 409 });
  }
  if ((c.negotiation_round ?? 0) !== 0 || c.negotiation_status !== "DRAFT") {
    return NextResponse.json(
      { error: "NEGOTIATION_EXHAUSTED", message: "微调次数已用尽（最多 1 次），请对方确认或拒绝" },
      { status: 409 },
    );
  }

  const body = (await req.json().catch(() => ({}))) as {
    amount?: unknown; startsAt?: unknown; stages?: unknown; customNotes?: unknown; reason?: unknown;
  };

  // 12 批三级合规：协商文本（备注/理由/阶段验收）🔴违法红线 400 不写入合同；🟠偏好放行（前端已提醒）。
  {
    const comp = checkTextsCompliance(collectStrings(body), await loadComplianceContext());
    if (comp.tier !== "ok") {
      const { logComplianceHit } = await import("@/lib/compliance/audit-log");
      await logComplianceHit({
        userId: user.id,
        source: "contracts.negotiate",
        tier: comp.tier,
        reasons: comp.reasons,
        text: collectStrings(body).join(" "),
      });
    }
    if (comp.tier === "hard") {
      return NextResponse.json(
        { error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons },
        { status: 400 },
      );
    }
  }

  let oldTerms: Record<string, unknown> = {};
  try {
    oldTerms = c.terms ? (JSON.parse(c.terms) as Record<string, unknown>) : {};
  } catch {
    oldTerms = {};
  }

  const newFields: Record<string, unknown> = {};
  let newAmountYuan = Number(oldTerms.amountYuan ?? c.amount ?? 0) || 0;
  if (body.amount !== undefined) {
    const amt = Number(body.amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      return NextResponse.json({ error: "金额非法" }, { status: 400 });
    }
    newAmountYuan = amt;
    newFields.amountYuan = amt;
  }
  if (typeof body.startsAt === "string" && body.startsAt) {
    if (Number.isNaN(Date.parse(body.startsAt))) {
      return NextResponse.json({ error: "startsAt 非法" }, { status: 400 });
    }
    newFields.startsAt = body.startsAt;
  }
  let newStages: StagePlanItem[] | undefined;
  if (body.stages !== undefined) {
    const plan = body.stages as StagePlanItem[];
    const errors = validateStagePlan(plan);
    if (errors.length > 0) {
      return NextResponse.json({ error: "阶段计划非法", detail: errors.join("；") }, { status: 400 });
    }
    newStages = plan.map((s) => ({ title: s.title, weightPct: s.weightPct, acceptance: s.acceptance }));
    newFields.stages = newStages;
  }
  if (typeof body.customNotes === "string") {
    newFields.customNotes = body.customNotes.slice(0, 1000);
  }
  if (Object.keys(newFields).length === 0) {
    return NextResponse.json({ error: "无可微调字段" }, { status: 400 });
  }

  const oldStages = Array.isArray(oldTerms.stages)
    ? (oldTerms.stages as Array<Record<string, unknown>>).map((s) => ({
        title: String(s.title ?? ""),
        weightPct: Number(s.weightPct),
        acceptance: String(s.acceptance ?? ""),
      }))
    : undefined;
  const diff = computeTermsDiff(
    {
      amountYuan: Number(oldTerms.amountYuan ?? c.amount ?? 0) || 0,
      startsAt: oldTerms.startsAt ?? null,
      stages: oldStages,
      customNotes: oldTerms.customNotes ?? null,
    },
    newFields,
  );
  if (diff.length === 0) {
    return NextResponse.json({ error: "未检测到实际变更" }, { status: 400 });
  }

  const effectiveStages = newStages ?? oldStages ?? [];
  const amounts = stageAmounts(newAmountYuan, effectiveStages);
  const newTerms = {
    ...oldTerms,
    ...(newFields.amountYuan !== undefined ? { amountYuan: newAmountYuan } : {}),
    ...(typeof newFields.startsAt === "string" ? { startsAt: newFields.startsAt } : {}),
    ...(typeof newFields.customNotes === "string" ? { customNotes: newFields.customNotes } : {}),
    ...(effectiveStages.length > 0
      ? { stages: effectiveStages.map((s, i) => ({ ...s, amountYuan: amounts[i] ?? 0 })) }
      : {}),
  };

  const nowIso = new Date().toISOString();
  // 模块3 P0：全文与最新 terms 同步重生成（消灭"卡片新价、全文旧价"）
  const { buildContractMarkdownFromTerms } = await import("@/lib/contract-builder");
  const regeneratedMarkdown = buildContractMarkdownFromTerms(newTerms as unknown as import("@/lib/contract-builder").SmartTerms, null);
  const { data: updated, error: updErr } = await svc
    .from("contracts")
    .update({
      terms: JSON.stringify(newTerms),
      amount: newAmountYuan,
      contract_doc_markdown: regeneratedMarkdown,
      terms_diff: diff,
      modify_reason: typeof body.reason === "string" ? body.reason.slice(0, 500) : null,
      modified_by: user.id,
      negotiation_status: "PENDING_COUNTERPARTY_CONFIRM",
      negotiation_round: 1,
      ...(isCustomer ? { agreed_by_customer_at: nowIso } : { agreed_by_provider_at: nowIso }),
    })
    .eq("id", contractId)
    .eq("fund_status", "PENDING_HELD")
    .eq("negotiation_round", 0)
    .select("id");
  if (updErr) return NextResponse.json({ error: updErr.message }, { status: 500 });
  if (!updated || (updated as unknown[]).length === 0) {
    return NextResponse.json({ error: "NEGOTIATION_CONFLICT", message: "并发协商冲突，请刷新重试" }, { status: 409 });
  }

  const { writeSystemEvent } = await import("@/lib/chat/system-event");
  await writeSystemEvent(contractId, "一方已发起修改约定，等待对方确认。", svc);

  const otherId = isCustomer ? c.provider_id : c.customer_id;
  if (otherId) {
    await svc.from("notifications").insert({
      user_id: otherId,
      title: "协议微调待确认",
      content: `对方已发起 1 次协议微调（${diff.map((d) => d.label).join("、")}），请确认或拒绝。`,
      type: "contract_negotiate",
      link_url: `/workspace/contracts/${contractId}`,
      metadata: { contractId, category: "order" },
    }).then(() => {}, () => {});
  }

  // 3B：金额/阶段变更后同步未放款分期行（协商仅允许 PENDING_HELD，行必全 PENDING）。
  // 行数不变时原地更新金额保行 ID（前端已载行不失效）；行数变化才删建重排。
  if (effectiveStages.length > 0) {
    try {
      const { data: existingRows } = await svc
        .from("milestone_schedules")
        .select("id, step_number, status")
        .eq("contract_id", contractId)
        .order("step_number", { ascending: true });
      const rows = (existingRows ?? []) as Array<{ id: string; step_number: number; status: string }>;
      const allPending = rows.every((r) => r.status === "PENDING");
      if (allPending && rows.length === effectiveStages.length) {
        for (let i = 0; i < rows.length; i++) {
          await svc
            .from("milestone_schedules")
            .update({ title: effectiveStages[i].title, amount: amounts[i] ?? 0 })
            .eq("id", rows[i].id);
        }
      } else if (allPending) {
        await svc.from("milestone_schedules").delete().eq("contract_id", contractId);
        const { error: msErr } = await svc.from("milestone_schedules").insert(
          effectiveStages.map((s, i) => ({
            contract_id: contractId,
            title: s.title,
            amount: amounts[i] ?? 0,
            step_number: i + 1,
            status: "PENDING",
            sla_hours: 48,
          })),
        );
        if (msErr) console.error("[contracts/negotiate] milestone resync failed:", msErr.message);
      }
    } catch (resyncErr) {
      console.error("[contracts/negotiate] milestone resync threw:", resyncErr);
    }
  }

  return NextResponse.json({
    ok: true,
    termsDiff: diff,
    negotiationStatus: "PENDING_COUNTERPARTY_CONFIRM",
    negotiationRound: 1,
  });
});
