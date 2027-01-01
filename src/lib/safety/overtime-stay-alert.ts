/**
 * 第2-2B刀 异常超时未离场预警（模仿 RideCheck 小时扫先例）：
 * - 扫描 STARTED 且 timeslot_end 已超时 >60 分钟的线下订单（无 timeslot_end 安全跳过，不瞎猜）；
 * - 合同 paused_at 非空（安灯暂停中）或纯线上单跳过；
 * - 经 evidence_log(overtime_stay_alert) 按合同幂等去重，同一合同仅预警一次；
 * - best-effort 通知买家、服务方与同家庭户主/代付人（去重），失败不回滚预警留痕。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { computeEvidenceHash } from "@/base/safe/evidence-chain";

type Svc = SupabaseClient;

export const OVERTIME_STAY_ALERT_GRACE_MS = 60 * 60_000;

export interface OvertimeStayAlertResult {
  scanned: number;
  alerted: number;
  skippedPaused: number;
  skippedOnline: number;
  skippedNoContract: number;
}

interface DemandRow {
  id: string;
  timeslot_end: string | null;
  protocol_id: string | null;
  demander_id: string | null;
  customer_id: string | null;
  account_group_id: string | null;
}

interface ContractRow {
  id: string;
  provider_id: string | null;
  customer_id: string | null;
  paused_at: string | null;
  terms: unknown;
}

function parseTerms(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const v = JSON.parse(raw) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

export async function sweepOvertimeStayAlerts(svc: Svc, now: Date): Promise<OvertimeStayAlertResult> {
  const result: OvertimeStayAlertResult = { scanned: 0, alerted: 0, skippedPaused: 0, skippedOnline: 0, skippedNoContract: 0 };
  const cutoffIso = new Date(now.getTime() - OVERTIME_STAY_ALERT_GRACE_MS).toISOString();
  const { data: demands, error } = await svc
    .from("demands")
    .select("id, timeslot_end, protocol_id, demander_id, customer_id, account_group_id")
    .eq("status", "STARTED")
    .not("timeslot_end", "is", null)
    .lte("timeslot_end", cutoffIso)
    .limit(50);
  if (error) throw error;
  const rows = (demands ?? []) as DemandRow[];
  result.scanned = rows.length;

  for (const demand of rows) {
    const endMs = demand.timeslot_end ? Date.parse(demand.timeslot_end) : NaN;
    if (!Number.isFinite(endMs) || now.getTime() - endMs <= OVERTIME_STAY_ALERT_GRACE_MS) continue;

    const { data: contractData } = await svc
      .from("contracts")
      .select("id, provider_id, customer_id, paused_at, terms")
      .eq("demand_id", demand.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const contract = contractData as ContractRow | null;
    if (!contract?.id) {
      result.skippedNoContract += 1;
      continue;
    }
    if (contract.paused_at) {
      result.skippedPaused += 1;
      continue;
    }

    // 纯线上单不适用「未离场」口径：协议 bizParams.onlineOnly 或合同 terms 任一为真即跳过。
    let onlineOnly = false;
    const terms = parseTerms(contract.terms);
    const termsBiz = (terms.bizParams ?? {}) as Record<string, unknown>;
    if (termsBiz.onlineOnly === true) onlineOnly = true;
    if (!onlineOnly && demand.protocol_id) {
      try {
        const { data: proto } = await svc
          .from("protocols")
          .select("category_fields")
          .eq("id", demand.protocol_id)
          .maybeSingle();
        const cf = ((proto as { category_fields?: Record<string, unknown> } | null)?.category_fields ?? {}) as Record<string, unknown>;
        const biz = (cf.bizParams ?? {}) as Record<string, unknown>;
        if (biz.onlineOnly === true) onlineOnly = true;
      } catch {
        /* 协议行缺席按线下口径继续 */
      }
    }
    if (onlineOnly) {
      result.skippedOnline += 1;
      continue;
    }

    // 幂等：同一合同仅发一次预警。
    const { data: existing } = await svc
      .from("evidence_log")
      .select("id")
      .eq("event_type", "overtime_stay_alert")
      .eq("payload->>contract_id", contract.id)
      .limit(1);
    if (((existing ?? []) as unknown[]).length > 0) continue;

    const nowIso = now.toISOString();
    const payload = {
      contract_id: contract.id,
      demand_id: demand.id,
      alerted_at: nowIso,
      timeslot_end: demand.timeslot_end,
    };
    const hash = computeEvidenceHash(demand.id, "overtime_stay_alert", payload, "GENESIS", nowIso);
    const { error: insertError } = await (svc.from("evidence_log") as unknown as {
      insert: (row: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;
    }).insert({
      order_id: null,
      event_type: "overtime_stay_alert",
      payload,
      payload_ref: null,
      captured_by: contract.provider_id ?? null,
      hash,
      prev_hash: "GENESIS",
    });
    if (insertError) continue;
    result.alerted += 1;

    // best-effort 提醒买家、服务方与同家庭户主/代付人（去重）。
    try {
      const targets = new Set<string>();
      const buyerId = contract.customer_id ?? demand.customer_id ?? demand.demander_id;
      if (buyerId) targets.add(buyerId);
      if (contract.provider_id) targets.add(contract.provider_id);
      if (demand.account_group_id) {
        const [{ data: memberRows }, { data: groupRow }] = await Promise.all([
          svc.from("group_members").select("user_id, member_role").eq("group_id", demand.account_group_id),
          svc.from("account_groups").select("owner_user_id").eq("id", demand.account_group_id).maybeSingle(),
        ]);
        const ownerId = (groupRow as { owner_user_id?: string | null } | null)?.owner_user_id ?? null;
        if (ownerId) targets.add(ownerId);
        for (const m of (memberRows ?? []) as Array<{ user_id: string; member_role: string }>) {
          if (m.member_role === "payer_admin") targets.add(m.user_id);
        }
      }
      if (targets.size > 0) {
        await svc.from("notifications").insert(
          [...targets].map((uid) => ({
            user_id: uid,
            title: "服务超时温馨提醒",
            content: "当前服务已超过预计结束时间，如仍在加钟请发起线上增项确认；如遇异常请长按求救或联系平台。",
            type: "contract_update",
            link_url: `/workspace/contracts/${contract.id}`,
            metadata: { contractId: contract.id, demandId: demand.id, category: "order" },
          })),
        );
      }
    } catch {
      /* 提醒失败不回滚预警留痕 */
    }
  }
  return result;
}
