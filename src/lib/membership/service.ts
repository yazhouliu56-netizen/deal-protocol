import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isAbuseCircuitTripped,
  MEMBER_DURATION_MS,
  MEMBERSHIP_PLAN_CODE,
  monthWindowStartIso,
  NORMAL_PERKS,
  subsidyAllowed,
  MEMBER_PERKS,
  voucherExpiresAtIso,
  VOUCHER_AMOUNTS,
  type AbuseSignals,
  type VoucherType,
} from "./core";

type Svc = SupabaseClient;

export interface MembershipView {
  active: boolean;
  planCode: string | null;
  expiresAt: string | null;
  monthlyCommissionSavedYuan: number;
  monthlyFreePostsUsed: number;
  monthlyBuddyFreeUsed: number;
  monthWindowStart: string;
  perks: typeof MEMBER_PERKS | typeof NORMAL_PERKS & { commissionDiscountRate?: number; monthlyCommissionSaveCapYuan?: number };
  tripped: boolean;
}

export async function loadMembership(svc: Svc, userId: string, nowMs: number = Date.now()): Promise<MembershipView> {
  const { data } = await svc
    .from("user_memberships")
    .select("plan_code, status, expires_at, monthly_commission_saved_yuan, monthly_free_posts_used, monthly_buddy_free_used, started_at")
    .eq("user_id", userId)
    .maybeSingle();
  const row = data as {
    plan_code?: string; status?: string; expires_at?: string;
    monthly_commission_saved_yuan?: number; monthly_free_posts_used?: number; monthly_buddy_free_used?: number; started_at?: string;
  } | null;
  const monthStart = monthWindowStartIso(nowMs);
  const monthActive = !!row?.started_at && Date.parse(row.started_at) >= Date.parse(monthStart);
  const isActive = !!row && row.status === "active" && row.expires_at != null && Date.parse(row.expires_at) > nowMs;
  return {
    active: isActive,
    planCode: isActive ? (row?.plan_code ?? MEMBERSHIP_PLAN_CODE) : null,
    expiresAt: isActive ? (row?.expires_at ?? null) : null,
    // 跨月窗口的计数器视为已重置（避免陈列旧月数据误判封顶）
    monthlyCommissionSavedYuan: isActive && monthActive ? Number(row?.monthly_commission_saved_yuan ?? 0) : 0,
    monthlyFreePostsUsed: isActive && monthActive ? Number(row?.monthly_free_posts_used ?? 0) : 0,
    monthlyBuddyFreeUsed: isActive && monthActive ? Number(row?.monthly_buddy_free_used ?? 0) : 0,
    monthWindowStart: monthStart,
    perks: isActive ? MEMBER_PERKS : NORMAL_PERKS,
    tripped: false,
  };
}

/** 互刷熔断信号（复用既有互刷环口径：同对 30 天已结算 ≥3 即命中；失败按未熔断放行 #10）。 */
export async function detectAbuseSignals(svc: Svc, userId: string, peerId?: string | null, nowMs: number = Date.now()): Promise<AbuseSignals> {
  try {
    if (!peerId) return {};
    const { checkMutualBrushPair } = await import("@/lib/gang-rules");
    const brush = await checkMutualBrushPair(svc, userId, peerId, nowMs);
    const alt = await checkMutualBrushPair(svc, peerId, userId, nowMs).catch(() => ({ hit: false }));
    return { mutualBrushHit: brush.hit || alt.hit };
  } catch {
    return {};
  }
}

export async function activateMembership(
  svc: Svc,
  userId: string,
  nowMs: number = Date.now(),
): Promise<{ active: boolean; expiresAt: string }> {
  const expiresAt = new Date(nowMs + MEMBER_DURATION_MS).toISOString();
  const { data: existing } = await svc.from("user_memberships").select("id, expires_at").eq("user_id", userId).maybeSingle();
  if (existing) {
    await svc.from("user_memberships").update({ status: "active", plan_code: MEMBERSHIP_PLAN_CODE, expires_at: expiresAt }).eq("user_id", userId);
  } else {
    await svc.from("user_memberships").insert({ user_id: userId, plan_code: MEMBERSHIP_PLAN_CODE, status: "active", started_at: new Date(nowMs).toISOString(), expires_at: expiresAt });
  }
  return { active: true, expiresAt };
}

/** 累计本月会员减免（封顶锁在结算服务调用前判定；此处提交后落账）。 */
export async function addCommissionSaved(svc: Svc, userId: string, amountYuan: number): Promise<void> {
  if (!(amountYuan > 0)) return;
  const view = await loadMembership(svc, userId);
  if (!view.active) return;
  const next = Math.round((view.monthlyCommissionSavedYuan + amountYuan) * 100) / 100;
  await svc.from("user_memberships").update({ monthly_commission_saved_yuan: next }).eq("user_id", userId);
}

export interface VoucherGrantResult {
  granted: boolean;
  reason?: "duplicate" | "tripped" | string;
  voucherId?: string;
}

/** 券自动/手动发放（同来源幂等：唯一键防重发；熔断期跳过一切补贴）。 */
export async function grantVoucher(
  svc: Svc,
  userId: string,
  type: VoucherType,
  sourceRef: string,
  opts?: { peerId?: string | null; amountYuan?: number; nowMs?: number },
): Promise<VoucherGrantResult> {
  const nowMs = opts?.nowMs ?? Date.now();
  const signals = await detectAbuseSignals(svc, opts?.peerId ?? null ? userId : userId, opts?.peerId ?? null, nowMs).catch(() => ({}));
  if (isAbuseCircuitTripped(signals)) return { granted: false, reason: "tripped" };
  const amount = opts?.amountYuan ?? VOUCHER_AMOUNTS[type];
  const { data: dup } = await svc
    .from("user_vouchers")
    .select("id")
    .eq("user_id", userId)
    .eq("voucher_type", type)
    .eq("source_ref", sourceRef)
    .maybeSingle();
  if (dup) return { granted: false, reason: "duplicate" };
  const { data: inserted, error } = await svc
    .from("user_vouchers")
    .insert({
      user_id: userId,
      voucher_type: type,
      amount_yuan: amount,
      min_order_yuan: 0,
      status: "available",
      source_ref: sourceRef,
      expires_at: voucherExpiresAtIso(type, nowMs),
    })
    .select("id")
    .single();
  if (error || !inserted) return { granted: false, reason: error?.message ?? "insert_failed" };
  return { granted: true, voucherId: (inserted as { id: string }).id };
}

export async function listUsableVouchers(svc: Svc, userId: string, nowMs: number = Date.now()): Promise<Array<Record<string, unknown>>> {
  const { data } = await svc
    .from("user_vouchers")
    .select("id, voucher_type, amount_yuan, min_order_yuan, status, source_ref, expires_at, created_at")
    .eq("user_id", userId)
    .eq("status", "available")
    .gt("expires_at", new Date(nowMs).toISOString())
    .order("expires_at", { ascending: true })
    .limit(20);
  return (data ?? []) as Array<Record<string, unknown>>;
}

export { subsidyAllowed, isAbuseCircuitTripped };
export type { AbuseSignals };
