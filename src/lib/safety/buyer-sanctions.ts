/**
 * 第2-4B刀 异常雇主分级反制（零迁移，数据面 evidence_log）：
 * 数据口径严格过滤驳回件——admin_verdict.payload.action 仅 warn|suspend|ban 计惩罚（dismiss 一律排除，
 * 且被 dismiss 结案的原投诉不再计未决高危，绝不误伤被诬告的正常老人）；
 * safety_abort 按不同 provider_id 去重；未结案 harassment_safety 高危投诉须 severity=high 且
 * verified_relation=true，按不同 reporter_id 去重。
 * 分级：suspended（suspend/ban 或 ≥2 次惩罚裁决或 ≥3 名不同风险上报者）封全部发单；
 * online_only（1 次 warn 或 ≥2 名）仅拦上门、放行纯线上；其余 normal。
 * DB 异常 fail-open（记 warn 不误杀正常发单）。
 */
import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

export type BuyerSanctionTier = "normal" | "online_only" | "suspended";

export interface BuyerSanctionEvaluation {
  tier: BuyerSanctionTier;
  penaltyCount: number;
  suspendBanCount: number;
  warnCount: number;
  distinctRiskReporters: number;
  safetyAbortProviders: string[];
  highRiskReporters: string[];
  riskReporters: string[];
  reasons: string[];
}

export interface BuyerSanctionCheck extends BuyerSanctionEvaluation {
  blocked: boolean;
  code: "BUYER_ORDER_SUSPENDED" | "BUYER_ONSITE_RESTRICTED" | null;
  status: 403 | null;
  failOpen?: boolean;
}

export interface BuyerSanctionInput {
  verdicts?: unknown;
  safetyAbortProviderIds?: unknown;
  safetyAborts?: unknown;
  highRiskReporterIds?: unknown;
  highRiskComplaints?: unknown;
}

const PENALTY_ACTIONS = new Set(["warn", "suspend", "ban"]);

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function actionOf(row: unknown): string {
  if (typeof row === "string") return row;
  const r = asRecord(row);
  const payload = asRecord(r.payload);
  const a = r.action ?? payload.action;
  return typeof a === "string" ? a : "";
}

function idOf(row: unknown, keys: string[]): string | null {
  if (typeof row === "string") return row.trim() ? row : null;
  const r = asRecord(row);
  const payload = asRecord(r.payload);
  for (const k of keys) {
    const v = r[k] ?? payload[k];
    if (typeof v === "string" && v.trim()) return v;
  }
  return null;
}

function idsOf(rows: unknown, keys: string[]): string[] {
  if (!Array.isArray(rows)) return [];
  const out: string[] = [];
  for (const row of rows) {
    const id = idOf(row, keys);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** 纯评估：惩罚裁决（排除 dismiss）+ 去重风险上报者 → 分级（确定性，无 IO）。 */
export function evaluateBuyerSanctionTier(input: BuyerSanctionInput = {}): BuyerSanctionEvaluation {
  const verdictRows = Array.isArray(input.verdicts) ? input.verdicts : [];
  let penaltyCount = 0;
  let warnCount = 0;
  let suspendBanCount = 0;
  for (const row of verdictRows) {
    const action = actionOf(row);
    if (!PENALTY_ACTIONS.has(action)) continue;
    penaltyCount += 1;
    if (action === "warn") warnCount += 1;
    else suspendBanCount += 1;
  }
  const safetyAbortProviders = idsOf(input.safetyAbortProviderIds ?? input.safetyAborts, ["provider_id", "providerId"]);
  const highRiskReporters = idsOf(input.highRiskReporterIds ?? input.highRiskComplaints, ["reporter_id", "reporterId"]);
  const riskReporters = [...new Set([...safetyAbortProviders, ...highRiskReporters])];

  let tier: BuyerSanctionTier = "normal";
  const reasons: string[] = [];
  if (suspendBanCount >= 1) reasons.push("存在暂停/封禁裁决");
  if (penaltyCount >= 2) reasons.push(`惩罚裁决 ${penaltyCount} 次`);
  if (riskReporters.length >= 3) reasons.push(`不同服务者安全上报/高危投诉 ${riskReporters.length} 人`);
  if (suspendBanCount >= 1 || penaltyCount >= 2 || riskReporters.length >= 3) {
    tier = "suspended";
  } else {
    if (warnCount >= 1) reasons.push("存在 1 次平台警告裁决");
    if (riskReporters.length >= 2) reasons.push(`不同服务者安全上报/高危投诉 ${riskReporters.length} 人`);
    if (warnCount >= 1 || riskReporters.length >= 2) tier = "online_only";
  }

  return {
    tier, penaltyCount, suspendBanCount, warnCount,
    distinctRiskReporters: riskReporters.length,
    safetyAbortProviders, highRiskReporters, riskReporters, reasons,
  };
}

function isOnlineOnlyBody(body: unknown): boolean {
  const b = asRecord(body);
  const biz = asRecord(b.bizParams);
  if (b.onlineOnly === true || biz.onlineOnly === true) return true;
  const mode = typeof b.deliveryMode === "string" ? b.deliveryMode.toLowerCase() : "";
  return mode.includes("online") || mode.includes("线上");
}

interface EvidenceRow { id?: string; payload?: Record<string, unknown> }

/** DB 检查：三路 evidence_log 口径汇总评估；suspended 拦全部、online_only 仅拦非纯线上；异常 fail-open。 */
export async function checkBuyerSanctionForDemand(svc: Svc, buyerId: string, body: unknown): Promise<BuyerSanctionCheck> {
  try {
    const [verdictsRes, abortsRes, complaintsRes] = await Promise.all([
      svc.from("evidence_log").select("id, payload").eq("event_type", "admin_verdict").eq("payload->>target_user", buyerId).limit(100),
      svc.from("evidence_log").select("id, payload").eq("event_type", "safety_abort").eq("payload->>buyer_id", buyerId).limit(100),
      svc.from("evidence_log").select("id, payload").eq("event_type", "complaint").limit(200),
    ]);
    if (verdictsRes.error) throw verdictsRes.error;
    if (abortsRes.error) throw abortsRes.error;
    if (complaintsRes.error) throw complaintsRes.error;

    const verdictRows = (verdictsRes.data ?? []) as EvidenceRow[];
    const closedComplaintIds = new Set(
      verdictRows.map((r) => asRecord(r.payload).complaint_id).filter((v): v is string => typeof v === "string" && !!v),
    );
    const safetyAbortProviderIds = ((abortsRes.data ?? []) as EvidenceRow[]).flatMap((r) => {
      const id = asRecord(r.payload).provider_id;
      return typeof id === "string" && id ? [id] : [];
    });
    const complaintRows = (complaintsRes.data ?? []) as EvidenceRow[];
    const highRiskReporterIds: string[] = [];
    for (const row of complaintRows) {
      const p = asRecord(row.payload);
      const target = p.target_user_id ?? p.target_user;
      if (target !== buyerId) continue;
      if (row.id && closedComplaintIds.has(row.id)) continue;
      if (p.category !== "harassment_safety" || p.severity !== "high" || p.verified_relation !== true) continue;
      const reporter = p.reporter_id;
      if (typeof reporter === "string" && reporter && !highRiskReporterIds.includes(reporter)) {
        highRiskReporterIds.push(reporter);
      }
    }

    const evaluation = evaluateBuyerSanctionTier({ verdicts: verdictRows, safetyAbortProviderIds, highRiskReporterIds });
    if (evaluation.tier === "suspended") {
      return { ...evaluation, blocked: true, code: "BUYER_ORDER_SUSPENDED", status: 403 };
    }
    if (evaluation.tier === "online_only" && !isOnlineOnlyBody(body)) {
      return { ...evaluation, blocked: true, code: "BUYER_ONSITE_RESTRICTED", status: 403 };
    }
    return { ...evaluation, blocked: false, code: null, status: null };
  } catch (e) {
    console.warn("[buyer-sanctions] check failed, fail-open:", e instanceof Error ? e.message : String(e));
    return { ...evaluateBuyerSanctionTier({}), blocked: false, code: null, status: null, failOpen: true };
  }
}
