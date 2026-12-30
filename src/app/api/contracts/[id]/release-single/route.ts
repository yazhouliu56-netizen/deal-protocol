import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { MilestoneRowError, releaseStageRow, settleContractIfComplete } from "@/lib/milestone/rows";

/**
 * 8A 整单放款兜底（C2）：无分期行的存量合同，需求方验收后一次放款。
 * POST /api/contracts/[id]/release-single（仅该合同需求方）
 * 前置：fund_status=HELD、关联需求已 COMPLETED、无任何分期行（有行请走分期放款）。
 * 动作：补建唯一分期行（整单一次交付，SUBMITTED）→ releaseStageRow → settleContractIfComplete。
 * 幂等护栏：分期行一旦存在即 409，绝不双付。
 */
export const POST = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();

  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, fund_status, paused_at, amount, demand_id")
    .eq("id", contractId)
    .single();
  if (!contract) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  const c = contract as {
    id: string;
    customer_id?: string | null;
    provider_id?: string | null;
    fund_status?: string | null;
    paused_at?: string | null;
    amount?: number | null;
    demand_id?: string | null;
  };
  if (c.paused_at) {
    return NextResponse.json({ error: "CONTRACT_PAUSED", message: "安灯暂停中，恢复作业后继续" }, { status: 409 });
  }
  if (c.customer_id !== user.id) {
    return NextResponse.json({ error: "仅需求方可以确认验收放款" }, { status: 403 });
  }
  if (c.fund_status !== "HELD") {
    return NextResponse.json({ error: "合同不在已托管状态，不可放款" }, { status: 409 });
  }

  const { data: existing } = await svc
    .from("milestone_schedules")
    .select("id")
    .eq("contract_id", contractId)
    .limit(1);
  if (existing && (existing as unknown[]).length > 0) {
    return NextResponse.json(
      { error: "EXISTING_MILESTONES", message: "该合同已有分期行，请按分期逐期放款" },
      { status: 409 },
    );
  }

  if (!c.demand_id) {
    return NextResponse.json({ error: "合同未关联需求，无法确认完工状态" }, { status: 409 });
  }
  const { data: demand } = await svc
    .from("demands")
    .select("status")
    .eq("id", c.demand_id)
    .maybeSingle();
  if ((demand as { status?: string } | null)?.status !== "COMPLETED") {
    return NextResponse.json(
      { error: "NOT_COMPLETED", message: "服务方尚未申报完工，暂不可放款" },
      { status: 409 },
    );
  }

  try {
    const { data: inserted, error: insErr } = await svc
      .from("milestone_schedules")
      .insert({
        contract_id: contractId,
        title: "整单一次交付",
        amount: Number(c.amount ?? 0),
        step_number: 1,
        status: "SUBMITTED",
      })
      .select("id")
      .single();
    if (insErr || !inserted) {
      return NextResponse.json({ error: "整单行补建失败，请稍后再试" }, { status: 500 });
    }
    const rowId = (inserted as { id: string }).id;
    const r = await releaseStageRow(svc, rowId, user.id, undefined, { pass: null });
    const settled = await settleContractIfComplete(svc, rowId);
    return NextResponse.json({ ok: true, released: r.released, contractSettled: settled.settled, amountYuan: r.amountYuan });
  } catch (e) {
    if (e instanceof MilestoneRowError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    return NextResponse.json({ error: "整单放款失败" }, { status: 500 });
  }
});
