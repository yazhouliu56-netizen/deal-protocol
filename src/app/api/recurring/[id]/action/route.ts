import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { maybeAdvanceRecurringPlan, type RecurringPlanRow } from "@/lib/recurring/plans";

/**
 * 批12 周期计划动作（仅当事双方）：
 * - pause: active→paused；resume: paused→active；cancel: active/paused→cancelled（终止后续周期）；
 * - generate: 当期合同已 SETTLED 时立即生成下一期（未结算 409，等结算钩子/cron 触发）。
 */
export const POST = withAuth(async (req, user, ...args) => {
  const planId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const body = (await req.json().catch(() => ({}))) as { action?: unknown };
  const action = body.action;
  if (action !== "pause" && action !== "resume" && action !== "cancel" && action !== "generate") {
    return NextResponse.json({ error: "action 仅支持 pause/resume/cancel/generate" }, { status: 400 });
  }
  const svc = getServiceClient();
  const { data: planRow } = await svc.from("recurring_plans").select("*").eq("id", planId).maybeSingle();
  const plan = (planRow ?? null) as RecurringPlanRow | null;
  if (!plan) return NextResponse.json({ error: "周期计划不存在" }, { status: 404 });
  if (plan.customer_id !== user.id && plan.provider_id !== user.id) {
    return NextResponse.json({ error: "仅计划当事双方可操作" }, { status: 403 });
  }

  if (action === "generate") {
    if (plan.status !== "active") {
      return NextResponse.json({ error: "计划非进行中状态，无法生成下期", code: "PLAN_NOT_ACTIVE" }, { status: 409 });
    }
    if (!plan.last_contract_id) {
      return NextResponse.json({ error: "尚无当期合同" }, { status: 409 });
    }
    const { data: ctr } = await svc.from("contracts").select("fund_status").eq("id", plan.last_contract_id).maybeSingle();
    if ((ctr as { fund_status?: string } | null)?.fund_status !== "SETTLED") {
      return NextResponse.json(
        { error: "本期尚未结算，结算完成后将自动生成下一期（也可到期后由系统生成）", code: "CURRENT_CYCLE_NOT_SETTLED" },
        { status: 409 },
      );
    }
    const res = await maybeAdvanceRecurringPlan(svc, plan.last_contract_id);
    return NextResponse.json({ ok: true, advanced: res.advanced, newContractId: res.newContractId ?? null });
  }

  const nextStatus = action === "pause" ? "paused" : action === "resume" ? "active" : "cancelled";
  const allowedFrom = action === "resume" ? ["paused"] : ["active", "paused"];
  const { data: flipped } = await svc
    .from("recurring_plans")
    .update({ status: nextStatus })
    .eq("id", planId)
    .in("status", allowedFrom)
    .select("id");
  if (!flipped || (flipped as unknown[]).length === 0) {
    return NextResponse.json({ error: "当前状态不允许此操作" }, { status: 409 });
  }
  return NextResponse.json({ ok: true, status: nextStatus });
});
