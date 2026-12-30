import type { SupabaseClient } from "@supabase/supabase-js";
import {
  feeWaiverSourceRef,
  isAbuseCircuitTripped,
  MEMBER_DURATION_MS,
  MEMBERSHIP_PLAN_CODE,
  monthEndIso,
  monthlyFeeWaiverPct,
  monthWindowStartIso,
  NORMAL_PERKS,
  RESCHEDULE_WAIVER_CARDS_ON_ACTIVATION,
  RESCHEDULE_WAIVER_VALIDITY_MS,
  rescheduleCardSourceRef,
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
  opts?: { accountGroupId?: string | null },
): Promise<{ active: boolean; expiresAt: string }> {
  const expiresAt = new Date(nowMs + MEMBER_DURATION_MS).toISOString();
  const { data: existing } = await svc.from("user_memberships").select("id, expires_at").eq("user_id", userId).maybeSingle();
  const groupPatch = opts?.accountGroupId ? { account_group_id: opts.accountGroupId } : {};
  if (existing) {
    await svc.from("user_memberships").update({ status: "active", plan_code: MEMBERSHIP_PLAN_CODE, expires_at: expiresAt, ...groupPatch }).eq("user_id", userId);
  } else {
    await svc.from("user_memberships").insert({ user_id: userId, plan_code: MEMBERSHIP_PLAN_CODE, status: "active", started_at: new Date(nowMs).toISOString(), expires_at: expiresAt, ...groupPatch });
  }
  return { active: true, expiresAt };
}

/** 行字典 → MembershipView（继承解析与本人行共用同一口径）。 */
function membershipViewFromRow(
  row: {
    plan_code?: string; status?: string; expires_at?: string;
    monthly_commission_saved_yuan?: number; monthly_free_posts_used?: number; monthly_buddy_free_used?: number; started_at?: string;
  } | null,
  nowMs: number,
): MembershipView {
  const monthStart = monthWindowStartIso(nowMs);
  const monthActive = !!row?.started_at && Date.parse(row.started_at) >= Date.parse(monthStart);
  const isActive = !!row && row.status === "active" && row.expires_at != null && Date.parse(row.expires_at) > nowMs;
  return {
    active: isActive,
    planCode: isActive ? (row?.plan_code ?? MEMBERSHIP_PLAN_CODE) : null,
    expiresAt: isActive ? (row?.expires_at ?? null) : null,
    monthlyCommissionSavedYuan: isActive && monthActive ? Number(row?.monthly_commission_saved_yuan ?? 0) : 0,
    monthlyFreePostsUsed: isActive && monthActive ? Number(row?.monthly_free_posts_used ?? 0) : 0,
    monthlyBuddyFreeUsed: isActive && monthActive ? Number(row?.monthly_buddy_free_used ?? 0) : 0,
    monthWindowStart: monthStart,
    perks: isActive ? MEMBER_PERKS : NORMAL_PERKS,
    tripped: false,
  };
}

export interface EffectiveMembership {
  view: MembershipView;
  /** 实际持卡人（本人行 = 自己；继承时 = 同组持卡成员）。 */
  holderUserId: string;
  inherited: boolean;
  holderStartedAtMs: number | null;
}

/**
 * 批20 全家继承解析：本人无有效会员时，按家庭组找同组持卡成员的有效行
 * （优先 account_group_id 命中本单家庭者）。无家庭/无持卡人 → 本人普通视图（零漂移）。
 * 表缺席（未迁移）全程 try/catch 回落本人行。
 */
export async function loadEffectiveMembership(
  svc: Svc,
  userId: string,
  opts?: { accountGroupId?: string | null; nowMs?: number },
): Promise<EffectiveMembership> {
  const nowMs = opts?.nowMs ?? Date.now();
  const own = await loadMembership(svc, userId, nowMs);
  if (own.active) {
    const { data } = await svc.from("user_memberships").select("started_at").eq("user_id", userId).maybeSingle().then((r) => r, () => ({ data: null }));
    const started = (data as { started_at?: string } | null)?.started_at;
    return { view: own, holderUserId: userId, inherited: false, holderStartedAtMs: started ? Date.parse(started) : null };
  }
  try {
    let groupIds: string[] = opts?.accountGroupId ? [opts.accountGroupId] : [];
    if (groupIds.length === 0) {
      const { data: gm } = await svc.from("group_members").select("group_id").eq("user_id", userId).limit(5);
      groupIds = ((gm ?? []) as Array<{ group_id?: string }>).map((r) => r.group_id).filter((v): v is string => typeof v === "string");
    }
    for (const groupId of groupIds) {
      const { data: members } = await svc.from("group_members").select("user_id").eq("group_id", groupId);
      const memberIds = ((members ?? []) as Array<{ user_id?: string }>).map((r) => r.user_id).filter((v): v is string => typeof v === "string" && v !== userId);
      if (memberIds.length === 0) continue;
      const { data: rows } = await svc
        .from("user_memberships")
        .select("user_id, plan_code, status, expires_at, monthly_commission_saved_yuan, monthly_free_posts_used, monthly_buddy_free_used, started_at, account_group_id")
        .in("user_id", memberIds)
        .eq("status", "active");
      const actives = ((rows ?? []) as Array<Record<string, unknown>>).filter((r) => typeof r.expires_at === "string" && Date.parse(r.expires_at as string) > nowMs);
      actives.sort((a, b) => ((b.account_group_id === groupId ? 1 : 0) - (a.account_group_id === groupId ? 1 : 0)));
      const holder = actives[0];
      if (holder) {
        return {
          view: membershipViewFromRow(holder as never, nowMs),
          holderUserId: String(holder.user_id),
          inherited: true,
          holderStartedAtMs: typeof holder.started_at === "string" ? Date.parse(holder.started_at) : null,
        };
      }
    }
  } catch {
    /* 家庭表缺席按本人普通视图 */
  }
  return { view: own, holderUserId: userId, inherited: false, holderStartedAtMs: null };
}

/** 建约质保 +30 判定：本人或同家庭成员持有有效护航会员（FINAL §4）。 */
export async function hasHouseholdMembership(
  svc: Svc,
  userId: string,
  accountGroupId?: string | null,
  nowMs: number = Date.now(),
): Promise<boolean> {
  try {
    const eff = await loadEffectiveMembership(svc, userId, { accountGroupId, nowMs });
    return eff.view.active;
  } catch {
    return false;
  }
}

/** 累计本月会员减免（封顶锁在结算服务调用前判定；此处提交后落账）。 */
/**
 * 锁行累计本月已省（20270101 accrue_commission_saved_once）：按标记幂等、¥150 月封顶在库内收口，
 * 返回实际累计分。RPC 缺席回落旧视图口径（本地未迁移环境）。
 */
export async function accrueCommissionSavedOnce(
  svc: Svc,
  userId: string,
  cents: number,
  marker: string,
): Promise<number> {
  const amountCents = Math.round(cents);
  if (!(amountCents > 0)) return 0;
  const { data, error } = await svc.rpc("accrue_commission_saved_once", {
    p_user_id: userId,
    p_cents: amountCents,
    p_marker: marker,
  });
  if (!error) return Math.max(0, Math.round(Number(data ?? 0)));
  const e = error as { code?: string; message?: string };
  const missing = e.code === "PGRST202" || e.code === "42883" ||
    String(e.message ?? "").includes("accrue_commission_saved_once");
  if (!missing) throw new Error(`accrue_commission_saved_once failed (${e.code ?? "?"}): ${e.message ?? "unknown"}`);
  const view = await loadMembership(svc, userId);
  if (!view.active) return 0;
  const remainCents = Math.max(0, 15000 - Math.round(view.monthlyCommissionSavedYuan * 100));
  const allowed = Math.min(amountCents, remainCents);
  if (allowed > 0) {
    await addCommissionSaved(svc, userId, allowed / 100);
  }
  return allowed;
}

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
  const amount = opts?.amountYuan ?? (VOUCHER_AMOUNTS as Partial<Record<VoucherType, number>>)[type];
  if (amount == null) return { granted: false, reason: "amount_required" };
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

/** 预查去重后插入一张券行（source_ref 唯一索引兜底并发）。 */
async function insertVoucherOnce(
  svc: Svc,
  row: {
    user_id: string; voucher_type: VoucherType; amount_yuan: number | null; discount_pct: number | null;
    source_ref: string; expires_at: string;
  },
): Promise<{ granted: boolean; voucherId?: string }> {
  const { data: dup } = await svc
    .from("user_vouchers")
    .select("id")
    .eq("user_id", row.user_id)
    .eq("voucher_type", row.voucher_type)
    .eq("source_ref", row.source_ref)
    .maybeSingle();
  if (dup) return { granted: false };
  const { data: inserted, error } = await svc
    .from("user_vouchers")
    .insert({ ...row, min_order_yuan: 0, status: "available" })
    .select("id")
    .single();
  if (error || !inserted) return { granted: false };
  return { granted: true, voucherId: (inserted as { id: string }).id };
}

async function loadMembershipStartedAtMs(svc: Svc, userId: string): Promise<number | null> {
  try {
    const { data } = await svc.from("user_memberships").select("started_at").eq("user_id", userId).maybeSingle();
    const started = (data as { started_at?: string } | null)?.started_at;
    return started ? Date.parse(started) : null;
  } catch {
    return null;
  }
}

/**
 * 确保本月比例免服务费券存在（开通月 100% / 其后每月 50%，月底过期不累加；同月幂等一张）。
 * 由开通入口与家庭会员状态入口惰性调用（无 cron 依赖）。
 */
export async function ensureMonthlyFeeWaiverVoucher(
  svc: Svc,
  holderUserId: string,
  nowMs: number = Date.now(),
): Promise<{ granted: boolean; discountPct: number; voucherId?: string }> {
  const startedAt = (await loadMembershipStartedAtMs(svc, holderUserId)) ?? nowMs;
  const discountPct = monthlyFeeWaiverPct(startedAt, nowMs);
  const res = await insertVoucherOnce(svc, {
    user_id: holderUserId,
    voucher_type: "service_fee_waiver",
    amount_yuan: null,
    discount_pct: discountPct,
    source_ref: feeWaiverSourceRef(holderUserId, nowMs),
    expires_at: monthEndIso(nowMs),
  });
  return { granted: res.granted, discountPct, voucherId: res.voucherId };
}

/** 开通礼包：4 张豁免卡（12 个月有效）+ 当月比例免服务费券；重复调用幂等不重发。 */
export async function grantActivationPerks(
  svc: Svc,
  holderUserId: string,
  nowMs: number = Date.now(),
): Promise<{ cardsGranted: number; feeWaiver: { granted: boolean; discountPct: number; voucherId?: string } }> {
  let cardsGranted = 0;
  for (let i = 0; i < RESCHEDULE_WAIVER_CARDS_ON_ACTIVATION; i++) {
    const res = await insertVoucherOnce(svc, {
      user_id: holderUserId,
      voucher_type: "reschedule_waiver",
      amount_yuan: null,
      discount_pct: null,
      source_ref: rescheduleCardSourceRef(holderUserId, nowMs, i),
      expires_at: new Date(nowMs + RESCHEDULE_WAIVER_VALIDITY_MS).toISOString(),
    });
    if (res.granted) cardsGranted++;
  }
  const feeWaiver = await ensureMonthlyFeeWaiverVoucher(svc, holderUserId, nowMs);
  return { cardsGranted, feeWaiver };
}

/** 找一张可用比例免服务费券（最早过期优先）。 */
export async function findUsableFeeWaiverVoucher(
  svc: Svc,
  holderUserId: string,
  nowMs: number = Date.now(),
): Promise<{ id: string; discountPct: number } | null> {
  try {
    const { data } = await svc
      .from("user_vouchers")
      .select("id, discount_pct")
      .eq("user_id", holderUserId)
      .eq("voucher_type", "service_fee_waiver")
      .eq("status", "available")
      .gt("expires_at", new Date(nowMs).toISOString())
      .order("expires_at", { ascending: true })
      .limit(1);
    const row = ((data ?? []) as Array<{ id?: string; discount_pct?: number | null }>)[0];
    if (!row?.id || row.discount_pct == null) return null;
    return { id: row.id, discountPct: Number(row.discount_pct) };
  } catch {
    return null;
  }
}

/** 消费一张券（status CAS 防双花；返回是否翻转成功）。 */
export async function consumeVoucher(svc: Svc, voucherId: string, contractId: string): Promise<boolean> {
  try {
    const { data } = await svc
      .from("user_vouchers")
      .update({ status: "used", used_contract_id: contractId })
      .eq("id", voucherId)
      .eq("status", "available")
      .select("id");
    return !!data && (data as unknown[]).length > 0;
  } catch {
    return false;
  }
}

/** 结算消费比例免服务费券（找到并原子消费；无券/已用 → null 零漂移）。 */
export async function consumeFeeWaiverVoucher(
  svc: Svc,
  holderUserId: string,
  contractId: string,
  nowMs: number = Date.now(),
): Promise<{ voucherId: string; discountPct: number } | null> {
  const found = await findUsableFeeWaiverVoucher(svc, holderUserId, nowMs);
  if (!found) return null;
  const flipped = await consumeVoucher(svc, found.id, contractId);
  return flipped ? { voucherId: found.id, discountPct: found.discountPct } : null;
}

/** 找一张可用改期/违约豁免卡（候选持卡人：本人优先，其后同组持卡人）。 */
export async function findUsableRescheduleCard(
  svc: Svc,
  candidateUserIds: string[],
  nowMs: number = Date.now(),
): Promise<{ id: string; userId: string } | null> {
  const uniq = [...new Set(candidateUserIds.filter(Boolean))];
  if (uniq.length === 0) return null;
  try {
    const { data } = await svc
      .from("user_vouchers")
      .select("id, user_id")
      .in("user_id", uniq)
      .eq("voucher_type", "reschedule_waiver")
      .eq("status", "available")
      .gt("expires_at", new Date(nowMs).toISOString())
      .order("expires_at", { ascending: true })
      .limit(5);
    const rows = (data ?? []) as Array<{ id?: string; user_id?: string }>;
    // 本人卡优先（候选数组序即优先序）。
    for (const uid of uniq) {
      const hit = rows.find((r) => r.user_id === uid && r.id);
      if (hit) return { id: hit.id as string, userId: uid };
    }
    return null;
  } catch {
    return null;
  }
}

/** 双路径共用消费：改期超限 / 主取消违约金豁免时消费一张卡并返回卡面。 */
export async function consumeRescheduleWaiverCard(
  svc: Svc,
  candidateUserIds: string[],
  contractId: string,
  nowMs: number = Date.now(),
): Promise<{ voucherId: string; holderUserId: string } | null> {
  const found = await findUsableRescheduleCard(svc, candidateUserIds, nowMs);
  if (!found) return null;
  const flipped = await consumeVoucher(svc, found.id, contractId);
  return flipped ? { voucherId: found.id, holderUserId: found.userId } : null;
}

export { subsidyAllowed, isAbuseCircuitTripped };
export type { AbuseSignals };
