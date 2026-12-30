import type { SupabaseClient } from "@supabase/supabase-js";
import { getServiceClient } from "@/lib/supabase-client";
// 批13 SLA 复活：旧实现按 orders.contract_id 查阶段行，但现行主干从不建 orders 行（publish 无 contract_id、
// create-from-demand 零引用）→ 永远查不到、静默空转。改为直查 contracts + stage_entered_at（迁移默认 now()，
// 存量行自迁移起算，绝不误伤）。
import { addContractEvent } from "@/lib/contract/events";
import { getNextFundStatus } from "@/base/order/contract-engine";
import { getProtocol, resolveSlaPhases } from "@/base/order/protocol-definitions";
import { updateCredit } from "@/modules/m07-credit/credit-engine";
import { appendEvidence } from "@/modules/m11-evidence-log/evidence-chain";

type Svc = SupabaseClient;

export interface SlaContractRow {
  id: string;
  demand_id: string | null;
  customer_id: string;
  provider_id: string;
  fund_status: string;
  service_stage: number | null;
  dispute_status?: string | null;
  amount: number;
  protocol_id: string | null;
  stage_entered_at?: string | null;
  paused_at?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
}

/** 阶段显示名（1=接单到出发 ACCEPTED，2=出发到到达 DEPARTED，与 order-patch STAGE_NAMES 同轴）。 */
export const SLA_STAGE_LABELS: Record<number, string> = {
  1: "接单到出发",
  2: "出发到到达",
};

const STAGE_PHASE_KEY: Record<number, string> = { 1: "ACCEPTED", 2: "DEPARTED" };

/** 协议投影取该阶段 SLA 分钟数（秒转分）；未知协议/阶段 → null（不计时）。 */
export function slaPhaseMinutesForStage(protocolId: string | null | undefined, stage: number): number | null {
  const key = STAGE_PHASE_KEY[stage];
  if (!key || !protocolId) return null;
  try {
    const seconds = resolveSlaPhases(getProtocol(protocolId))[key];
    return typeof seconds === "number" && seconds > 0 ? seconds / 60 : null;
  } catch {
    return null;
  }
}

export interface SlaBreach {
  contract: SlaContractRow;
  stage: number;
  label: string;
  maxMinutes: number;
  elapsedMinutes: number;
}

function parseMs(v: unknown): number | null {
  if (typeof v !== "string" && typeof v !== "number") return null;
  const t = new Date(v).getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * 纯判定（可单测）：HELD + stage∈{1,2} + 无未决争议 + 已超时 → 违约清单。
 * 起点优先 stage_entered_at，回落 updated_at/created_at；时间不可解析则跳过（绝不误判超时）。
 */
export function findSlaBreachedContracts(
  rows: SlaContractRow[],
  nowMs: number,
  resolveMinutes: (protocolId: string | null, stage: number) => number | null = slaPhaseMinutesForStage,
): SlaBreach[] {
  const out: SlaBreach[] = [];
  for (const c of rows) {
    if (c.fund_status !== "HELD") continue;
    // 全站重整第3批：安灯暂停中不计时不处置（恢复时 stage_entered_at 已顺延）。
    if (c.paused_at) continue;
    const stage = c.service_stage ?? 0;
    const label = SLA_STAGE_LABELS[stage];
    if (!label) continue;
    if (c.dispute_status && c.dispute_status !== "NONE") continue;
    const maxMinutes = resolveMinutes(c.protocol_id ?? null, stage);
    if (maxMinutes == null) continue;
    const startMs = parseMs(c.stage_entered_at) ?? parseMs(c.updated_at) ?? parseMs(c.created_at);
    if (startMs == null) continue;
    const elapsedMinutes = (nowMs - startMs) / 60000;
    if (elapsedMinutes < maxMinutes) continue;
    out.push({ contract: c, stage, label, maxMinutes, elapsedMinutes: Math.round(elapsedMinutes) });
  }
  return out;
}

export async function checkAndEnforceSLA(svcParam?: Svc): Promise<string[]> {
  const supabase = svcParam ?? getServiceClient();
  const { data: contracts } = await supabase
    .from("contracts")
    .select("id, demand_id, customer_id, provider_id, fund_status, service_stage, dispute_status, amount, protocol_id, stage_entered_at, paused_at, updated_at, created_at")
    .eq("fund_status", "HELD")
    .in("service_stage", [1, 2]);

  const rows = ((contracts ?? []) as unknown as SlaContractRow[]);
  if (rows.length === 0) return [];

  const results: string[] = [];
  for (const breach of findSlaBreachedContracts(rows, Date.now())) {
    await enforceSLABreach(supabase, breach, results);
  }
  return results;
}

async function enforceSLABreach(svc: Svc, breach: SlaBreach, results: string[]): Promise<void> {
  const { contract, stage, label, maxMinutes } = breach;
  const penaltyPct = 0.05;
  const compensationAmount = Math.round(Number(contract.amount ?? 0) * penaltyPct * 100) / 100;

  const protocolDef = contract.protocol_id ? getProtocol(contract.protocol_id) : undefined;
  const targetFundStatus = (protocolDef ? getNextFundStatus(protocolDef, "sla_breach") : null) ?? "CANCELLED";

  // 先落存证（失败不动合同状态，避免已取消却无证据链）
  const ev = await appendEvidence({
    protocolId: contract.protocol_id ?? undefined,
    orderId: contract.id,
    eventType: "SLA_AUTO_RELEASED",
    payload: {
      contract_id: contract.id,
      provider_id: contract.provider_id,
      customer_id: contract.customer_id,
      stage,
      elapsed_minutes: breach.elapsedMinutes,
      sla_max_minutes: maxMinutes,
      compensation: compensationAmount,
      target_fund_status: targetFundStatus,
    },
  });
  if (!ev) {
    results.push(`SLA_FAIL ${contract.id}: evidence append failed`);
    return;
  }

  // CAS 抢占：仍 HELD 且仍在同一阶段才执行违约处置（并发双跑只成一个）
  const { data: flipped } = await svc
    .from("contracts")
    .update({ fund_status: targetFundStatus })
    .eq("id", contract.id)
    .eq("fund_status", "HELD")
    .eq("service_stage", stage)
    .is("paused_at", null)
    .select("id");
  if (!flipped || (flipped as unknown[]).length === 0) {
    results.push(`SLA_SKIP ${contract.id}: contract already advanced`);
    return;
  }

  await addContractEvent({
    contractId: contract.id,
    actorId: "system",
    fromStatus: "HELD",
    toStatus: targetFundStatus,
    action: "sla_breach",
    reason: `SLA超时: ${label}超过${maxMinutes}分钟`,
  });

  const evObj = (typeof ev === "object" && ev !== null ? ev : {}) as { id?: unknown; evidence_id?: unknown; hash?: unknown };
  const evidenceId =
    typeof evObj.id === "string" ? evObj.id
    : typeof evObj.evidence_id === "string" ? evObj.evidence_id
    : typeof evObj.hash === "string" ? evObj.hash
    : `ev_${contract.id}`;
  await updateCredit({
    userId: contract.provider_id,
    eventType: "violation",
    evidenceId,
    description: `SLA超时违约: ${label}超时，订单${contract.id}已取消`,
  });

  await svc.from("wallet_logs").insert({
    provider_id: contract.provider_id,
    amount: compensationAmount,
    type: "SLA_RELEASE",
    order_id: contract.id,
    description: `SLA auto release penalty: ¥${compensationAmount} for contract ${contract.id}`,
  });

  if (compensationAmount > 0) {
    await svc
      .from("insurance_pool")
      .insert({
        protocol_id: contract.demand_id,
        contract_id: contract.id,
        amount: compensationAmount,
        type: "payout",
        sub_type: "warranty",
        description: `SLA违约赔偿: ${label}超时，向买家赔付${compensationAmount}`,
      })
      .maybeSingle();
  }

  results.push(
    `SLA_ENFORCED ${contract.id}: ${label} over ${maxMinutes}m, compensated ¥${compensationAmount}`,
  );
}

// 说明：进程内 setInterval 轮询壳已于 D-5 Phase D 物理退役，统一由
// api/cron/check-timeouts 以 CRON_SECRET Bearer 触发（本函数为唯一事实源，svc 可注入便于单测）。
