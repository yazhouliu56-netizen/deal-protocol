/**
 * 第2-3B刀 每日合规复核与透明违约淘汰巡检（挂 check-timeouts daily 段，service_role 执行）：
 * - sweepQualificationExpiry：已过期资质置 verified=false 并通知；14 天内将过期幂等提醒一次；
 * - sweepViolationSuspensions：近 30 天 credit_events 负向扣分（真实列名 user_id/delta/created_at）
 *   命中「单次 ≤-5 事件 ≥3 次」或「累计 ≤-30」时，双表停单 + account_suspension 台账 + 透明通知
 *   （具体次数/总扣分/申诉指引写明，杜绝无声黑箱）；已停单/已有台账不重复刷。
 * 证据行不存真名/证件原文；通知链接统一 /workspace/skills。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { computeEvidenceHash } from "@/base/safe/evidence-chain";

type Svc = SupabaseClient;

const DAY_MS = 86_400_000;
export const EXPIRY_WARN_WINDOW_MS = 14 * DAY_MS;
export const VIOLATION_WINDOW_MS = 30 * DAY_MS;
export const VIOLATION_PENALTY_DELTA = -5;
export const VIOLATION_PENALTY_MIN_COUNT = 3;
export const VIOLATION_CUMULATIVE_DELTA = -30;

export interface QualificationExpiryResult { scanned: number; expired: number; warned: number }
export interface ViolationSuspensionResult { scannedUsers: number; suspended: number; skippedAlready: number }

interface QualRow { id: string; user_id: string | null; category?: string | null; qualification_type?: string | null; expires_at?: string | null }

async function insertEvidence(svc: Svc, eventType: string, payload: Record<string, unknown>, userId: string | null, now: Date): Promise<void> {
  const nowIso = now.toISOString();
  const hash = computeEvidenceHash(userId ?? "system", eventType, payload, "GENESIS", nowIso);
  try {
    await (svc.from("evidence_log") as unknown as { insert: (row: Record<string, unknown>) => Promise<{ error: unknown }> }).insert({
      order_id: null, event_type: eventType, payload, payload_ref: null, captured_by: userId, hash, prev_hash: "GENESIS",
    });
  } catch { /* 留痕失败不回滚已生效的停权/失效处置（处置行已落库） */ }
}

async function notify(svc: Svc, userId: string, title: string, content: string, meta: Record<string, unknown>): Promise<void> {
  try {
    await svc.from("notifications").insert({
      user_id: userId, title, content, type: "contract_update", link_url: "/workspace/skills",
      metadata: { category: "order", ...meta },
    });
  } catch { /* 提醒失败不回滚处置留痕 */ }
}

export async function sweepQualificationExpiry(svc: Svc, now: Date): Promise<QualificationExpiryResult> {
  const result: QualificationExpiryResult = { scanned: 0, expired: 0, warned: 0 };
  const { data } = await svc.from("provider_qualifications")
    .select("id, user_id, category, qualification_type, verified, expires_at, qualification_ref")
    .eq("verified", true)
    .not("expires_at", "is", null)
    .order("expires_at", { ascending: true })
    .limit(200);
  const rows = (data ?? []) as QualRow[];
  result.scanned = rows.length;
  const nowMs = now.getTime();
  const warnCutoffIso = new Date(nowMs - EXPIRY_WARN_WINDOW_MS).toISOString();

  for (const row of rows) {
    if (!row.id || !row.user_id || !row.expires_at) continue;
    const expMs = Date.parse(row.expires_at);
    if (!Number.isFinite(expMs)) continue;

    if (expMs < nowMs) {
      await svc.from("provider_qualifications").update({ verified: false }).eq("id", row.id);
      await insertEvidence(svc, "qualification_expired", {
        user_id: row.user_id, qualification_id: row.id, category: row.category ?? null,
        qualification_type: row.qualification_type ?? null, expires_at: row.expires_at, expired_at: now.toISOString(),
      }, row.user_id, now);
      await notify(svc, row.user_id, "资质已过期并暂停生效", "您的资质已过期并暂停生效，请重新认证后再接对应订单。", { qualificationId: row.id });
      result.expired += 1;
      continue;
    }

    if (expMs <= nowMs + EXPIRY_WARN_WINDOW_MS) {
      const { data: existing } = await svc.from("evidence_log")
        .select("id")
        .eq("event_type", "qualification_expiry_warn")
        .eq("payload->>qualification_id", row.id)
        .gte("created_at", warnCutoffIso)
        .limit(1);
      if (((existing ?? []) as unknown[]).length > 0) continue;
      await insertEvidence(svc, "qualification_expiry_warn", {
        user_id: row.user_id, qualification_id: row.id, category: row.category ?? null,
        qualification_type: row.qualification_type ?? null, expires_at: row.expires_at, warned_at: now.toISOString(),
      }, row.user_id, now);
      await notify(svc, row.user_id, "资质即将到期提醒", "您的资质将于 14 天内过期，请提前重新认证，避免影响接单。", { qualificationId: row.id });
      result.warned += 1;
    }
  }
  return result;
}

interface CreditEventRow { user_id: string | null; delta: number | string | null }

export async function sweepViolationSuspensions(svc: Svc, now: Date): Promise<ViolationSuspensionResult> {
  const result: ViolationSuspensionResult = { scannedUsers: 0, suspended: 0, skippedAlready: 0 };
  const windowStartIso = new Date(now.getTime() - VIOLATION_WINDOW_MS).toISOString();
  const { data } = await svc.from("credit_events")
    .select("user_id, delta, created_at, reason")
    .lt("delta", 0)
    .gte("created_at", windowStartIso)
    .order("created_at", { ascending: true })
    .limit(2000);
  const events = (data ?? []) as CreditEventRow[];

  const byUser = new Map<string, { penaltyCount: number; cumulative: number }>();
  for (const ev of events) {
    if (!ev.user_id) continue;
    const delta = Number(ev.delta);
    if (!Number.isFinite(delta) || delta >= 0) continue;
    const agg = byUser.get(ev.user_id) ?? { penaltyCount: 0, cumulative: 0 };
    agg.cumulative += delta;
    if (delta <= VIOLATION_PENALTY_DELTA) agg.penaltyCount += 1;
    byUser.set(ev.user_id, agg);
  }
  result.scannedUsers = byUser.size;

  for (const [userId, agg] of byUser) {
    const penaltyHit = agg.penaltyCount >= VIOLATION_PENALTY_MIN_COUNT;
    const cumulativeHit = agg.cumulative <= VIOLATION_CUMULATIVE_DELTA;
    if (!penaltyHit && !cumulativeHit) continue;

    // 已停单或已有未结案停权台账 → 跳过，不重复刷（透明只发一次）。
    const [{ data: profile }, { data: existing }] = await Promise.all([
      svc.from("profiles").select("id, is_online").eq("id", userId).maybeSingle(),
      svc.from("evidence_log").select("id").eq("event_type", "account_suspension").eq("payload->>user_id", userId).limit(1),
    ]);
    if ((profile as { is_online?: unknown } | null)?.is_online === false || ((existing ?? []) as unknown[]).length > 0) {
      result.skippedAlready += 1;
      continue;
    }

    const reasons: string[] = [];
    if (penaltyHit) reasons.push(`近30天单次扣分≥5分的严重违约事件 ${agg.penaltyCount} 次`);
    if (cumulativeHit) reasons.push(`近30天累计扣分 ${agg.cumulative} 分`);

    await svc.from("profiles").update({ is_online: false }).eq("id", userId);
    await svc.from("provider_categories").update({ is_online: false }).eq("user_id", userId);
    await insertEvidence(svc, "account_suspension", {
      user_id: userId, penalty_count: agg.penaltyCount, cumulative_delta: agg.cumulative,
      window_days: 30, reasons, suspended_at: now.toISOString(),
    }, userId, now);
    await notify(
      svc, userId, "账号接单已暂停（透明复核说明）",
      `因近30天严重违约扣分事件 ${agg.penaltyCount} 次、累计扣分 ${agg.cumulative} 分，已按公开阈值暂停接单（${reasons.join("；")}）。如有异议，可在技能中心查看资质与考核状态，并通过平台客服申诉复核。`,
      { penaltyCount: agg.penaltyCount, cumulativeDelta: agg.cumulative, windowDays: 30 },
    );
    result.suspended += 1;
  }
  return result;
}
