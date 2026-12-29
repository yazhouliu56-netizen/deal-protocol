import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

/**
 * 批12 周期性订阅服务契约（按次托管、不捆绑巨款）：
 * 第 1 期接单建约时落 recurring_plans；每期合同 SETTLED 后经 maybeAdvanceRecurringPlan
 * 自动生成下一期真实合同（沿用条款与抽佣快照、定向给同一服务方、待买家确认托管付款）。
 * cron 扫 next_run_at 到期且本期已结算的计划兜底（结算钩子缺席时不丢期）。
 */

export type RecurringFrequency = "weekly" | "biweekly" | "monthly";

export interface RecurringConfig {
  frequency: RecurringFrequency;
  totalCycles: number;
}

export function normalizeRecurringConfig(raw: unknown): RecurringConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { frequency?: unknown; totalCycles?: unknown; enabled?: unknown };
  if (r.enabled === false) return null;
  const frequency = r.frequency === "weekly" || r.frequency === "biweekly" || r.frequency === "monthly" ? r.frequency : null;
  const totalCycles = Number(r.totalCycles);
  if (!frequency || !Number.isInteger(totalCycles) || totalCycles < 2 || totalCycles > 12) return null;
  return { frequency, totalCycles };
}

export function nextRunDate(frequency: RecurringFrequency, from: Date): Date {
  const d = new Date(from.getTime());
  if (frequency === "weekly") d.setDate(d.getDate() + 7);
  else if (frequency === "biweekly") d.setDate(d.getDate() + 14);
  else {
    // 月末钳制：1月31日 +1月 → 2月28日（不得溢出到 3 月）
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + 1);
    const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, lastDay));
  }
  return d;
}

export interface RecurringPlanRow {
  id: string;
  customer_id: string;
  provider_id: string;
  source_demand_id: string | null;
  last_contract_id: string | null;
  title: string;
  category: string;
  frequency: RecurringFrequency;
  total_cycles: number;
  completed_cycles: number;
  amount_per_cycle: number;
  next_run_at: string | null;
  status: string;
  config_snapshot: Record<string, unknown>;
  created_at: string;
}

export async function createRecurringPlanForContract(
  svc: Svc,
  input: {
    contractId: string;
    demandId: string | null;
    customerId: string | null;
    providerId: string | null;
    title: string;
    category: string;
    amountPerCycle: number;
    recurring: unknown;
  },
): Promise<string | null> {
  const cfg = normalizeRecurringConfig(input.recurring);
  if (!cfg || !input.customerId || !input.providerId) return null;
  const { data: existing } = await svc
    .from("recurring_plans")
    .select("id")
    .eq("last_contract_id", input.contractId)
    .maybeSingle();
  if (existing) return String((existing as { id: string }).id);
  const { data: inserted, error } = await svc
    .from("recurring_plans")
    .insert({
      customer_id: input.customerId,
      provider_id: input.providerId,
      source_demand_id: input.demandId,
      last_contract_id: input.contractId,
      title: input.title.slice(0, 120),
      category: String(input.category ?? "").slice(0, 60),
      frequency: cfg.frequency,
      total_cycles: cfg.totalCycles,
      completed_cycles: 0,
      amount_per_cycle: input.amountPerCycle,
      next_run_at: nextRunDate(cfg.frequency, new Date()).toISOString(),
      status: "active",
      config_snapshot: { countedContractId: null, generatedForContractId: null },
    })
    .select("id")
    .single();
  if (error || !inserted) {
    console.warn("[recurring] plan insert failed:", error?.message ?? "no row");
    return null;
  }
  return String((inserted as { id: string }).id);
}

async function generateNextCycleContract(
  svc: Svc,
  plan: RecurringPlanRow,
  nextCycleNo: number,
): Promise<string | null> {
  const { data: srcDemand } = plan.source_demand_id
    ? await svc.from("demands").select("*").eq("id", plan.source_demand_id).maybeSingle()
    : { data: null };
  const src = (srcDemand ?? null) as Record<string, unknown> | null;
  if (!src) return null;
  const { data: srcProto } = src.protocol_id
    ? await svc.from("protocols").select("*").eq("id", src.protocol_id).maybeSingle()
    : { data: null };
  const proto = (srcProto ?? null) as Record<string, unknown> | null;
  const catFields = ((proto?.category_fields ?? {}) as Record<string, unknown>) ?? {};
  const biz = ((catFields.bizParams ?? {}) as Record<string, unknown>) ?? {};
  const nextRunIso = nextRunDate(plan.frequency, new Date()).toISOString();
  const cycleTitle = `${plan.title}（第${nextCycleNo}期）`;
  const newBiz = {
    ...biz,
    recurring: { frequency: plan.frequency, totalCycles: plan.total_cycles, cycle: nextCycleNo, fromPlanId: plan.id },
  };
  const { data: newProto, error: protoErr } = await svc.from("protocols").insert({
    demander_id: plan.customer_id,
    provider_id: plan.provider_id,
    category: proto?.category ?? plan.category,
    core_fields: { ...((proto?.core_fields ?? {}) as Record<string, unknown>), title: cycleTitle },
    category_fields: { ...catFields, bizParams: newBiz, startsAt: nextRunIso },
    status: "pending_confirm",
    risk_tier: proto?.risk_tier ?? "low",
    response_mode: proto?.response_mode ?? "grab_first",
    ...(proto?.location ? { location: proto.location } : {}),
  }).select("id").single();
  if (protoErr || !newProto) {
    console.warn("[recurring] next protocol insert failed:", protoErr?.message ?? "no row");
    return null;
  }
  const newProtoId = String((newProto as { id: string }).id);
  const { data: newDemand, error: demErr } = await svc.from("demands").insert({
    protocol_id: newProtoId,
    demander_id: plan.customer_id,
    client_id: plan.customer_id,
    customer_id: plan.customer_id,
    title: cycleTitle,
    description: String(src.description ?? plan.title),
    price: plan.amount_per_cycle,
    status: "OPEN",
    target_provider_id: plan.provider_id,
    ...(typeof src.latitude === "number" ? { latitude: src.latitude } : {}),
    ...(typeof src.longitude === "number" ? { longitude: src.longitude } : {}),
  }).select("id").single();
  if (demErr || !newDemand) {
    console.warn("[recurring] next demand insert failed:", demErr?.message ?? "no row");
    await svc.from("protocols").delete().eq("id", newProtoId).then(() => {}, () => {});
    return null;
  }
  const newDemandId = String((newDemand as { id: string }).id);
  const { createContractForDemand } = await import("@/lib/contract/create-from-demand");
  const created = await createContractForDemand(
    {
      id: newDemandId,
      demander_id: plan.customer_id,
      title: cycleTitle,
      description: String(src.description ?? plan.title),
      price: plan.amount_per_cycle,
      protocol_id: newProtoId,
    },
    plan.provider_id,
    { sourceMode: "A1_DIRECT" },
  );
  await svc.from("demands")
    .update({ status: "ASSIGNED", matched_provider_id: plan.provider_id })
    .eq("id", newDemandId)
    .then(() => {}, () => {});
  try {
    const { writeSystemEvent } = await import("@/lib/chat/system-event");
    await writeSystemEvent(created.contractId, `📅 周期服务第${nextCycleNo}期已生成，等下单人确认并付款到平台暂存。`, svc);
  } catch { /* 系统气泡失败不阻断生成 */ }
  await svc.from("notifications").insert([
    {
      user_id: plan.customer_id,
      title: `📅 周期服务第${nextCycleNo}期：请确认付款`,
      content: `「${plan.title}」第${nextCycleNo}期已生成，请确认约定并把款付到平台暂存后开始服务。`,
      type: "order",
      link_url: `/workspace/contracts/${created.contractId}`,
      metadata: { contractId: created.contractId, category: "order", recurringPlanId: plan.id },
    },
    {
      user_id: plan.provider_id,
      title: `📅 周期第${nextCycleNo}期已生成`,
      content: `「${plan.title}」第${nextCycleNo}期已定向发给您，等下单人把款付到平台暂存后即可开始服务。`,
      type: "order",
      link_url: `/workspace/contracts/${created.contractId}`,
      metadata: { contractId: created.contractId, category: "order", recurringPlanId: plan.id },
    },
  ]).then(() => {}, () => {});
  return created.contractId;
}

/**
 * 结算推进（幂等）：本期合同 SETTLED 后调用。
 * countedContractId 防重复计数、generatedForContractId 防重复生成；
 * 达总期数置 completed。被结算钩子与 cron 到期扫描共用。
 */
export async function maybeAdvanceRecurringPlan(
  svc: Svc,
  contractId: string,
): Promise<{ advanced: "generated" | "completed" | "noop"; newContractId?: string }> {
  const { data: planRow } = await svc
    .from("recurring_plans")
    .select("*")
    .eq("last_contract_id", contractId)
    .eq("status", "active")
    .maybeSingle();
  const plan = (planRow ?? null) as RecurringPlanRow | null;
  if (!plan) return { advanced: "noop" };
  const snap = (plan.config_snapshot ?? {}) as Record<string, unknown>;
  let completed = plan.completed_cycles;
  if (snap.countedContractId !== contractId) completed = plan.completed_cycles + 1;
  if (completed >= plan.total_cycles) {
    await svc.from("recurring_plans").update({
      completed_cycles: completed,
      status: "completed",
      next_run_at: null,
      config_snapshot: { ...snap, countedContractId: contractId },
    }).eq("id", plan.id);
    return { advanced: "completed" };
  }
  if (snap.generatedForContractId === contractId && snap.countedContractId === contractId) {
    return { advanced: "noop" };
  }
  const nextCycleNo = completed + 1;
  const newContractId = await generateNextCycleContract(svc, plan, nextCycleNo);
  if (!newContractId) return { advanced: "noop" };
  await svc.from("recurring_plans").update({
    completed_cycles: completed,
    last_contract_id: newContractId,
    next_run_at: nextRunDate(plan.frequency, new Date()).toISOString(),
    config_snapshot: { ...snap, countedContractId: contractId, generatedForContractId: contractId },
  }).eq("id", plan.id);
  return { advanced: "generated", newContractId };
}

/** cron 兜底扫描：active 且 next_run_at 已到、且当期合同已 SETTLED → 推进生成下一期。 */
export async function sweepDueRecurringPlans(svc: Svc, nowIso: string = new Date().toISOString()): Promise<{ scanned: number; generated: number }> {
  const { data: rows } = await svc
    .from("recurring_plans")
    .select("*")
    .eq("status", "active")
    .lte("next_run_at", nowIso)
    .limit(50);
  let generated = 0;
  for (const r of ((rows ?? []) as RecurringPlanRow[])) {
    if (!r.last_contract_id) continue;
    const { data: ctr } = await svc.from("contracts").select("fund_status").eq("id", r.last_contract_id).maybeSingle();
    if ((ctr as { fund_status?: string } | null)?.fund_status !== "SETTLED") continue;
    const res = await maybeAdvanceRecurringPlan(svc, r.last_contract_id);
    if (res.advanced === "generated") generated++;
  }
  return { scanned: (rows ?? []).length, generated };
}

export async function listMyRecurringPlans(svc: Svc, userId: string): Promise<RecurringPlanRow[]> {
  const { data } = await svc
    .from("recurring_plans")
    .select("*")
    .or(`customer_id.eq.${userId},provider_id.eq.${userId}`)
    .order("created_at", { ascending: false })
    .limit(50);
  return ((data ?? []) as RecurringPlanRow[]);
}
