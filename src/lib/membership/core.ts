/**
 * 批19C 双身份通用超级会员纯口径与防薅四道锁：
 * 1) 抽佣减免封顶 ¥150/月（达顶自动停减）；2) 免费额度硬上限（发单 10/周、搭子 8/周、Live 20 次/日）；
 * 3) 互刷/同设备高频命中 → 会员免佣与一切抵扣券熔断跳过（宁可少让利，绝不被薅）；
 * 4) 基础体验零减损：非会员额度与存量口径一致。
 */
export const MEMBERSHIP_PLAN_CODE = "super";
export const MEMBER_DURATION_MS = 30 * 86400_000;

export const MEMBER_PERKS = {
  weeklyFreePosts: 10,
  weeklyBuddyFree: 8,
  liveDailySessions: 20,
  commissionDiscountRate: 0.025,
  monthlyCommissionSaveCapYuan: 150,
} as const;

export const NORMAL_PERKS = {
  weeklyFreePosts: 3,
  weeklyBuddyFree: 2,
  liveDailySessions: 10,
} as const;

export function monthWindowStartIso(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
}

/** 佣金减免：基础佣金 ×2.5%，封顶至本月剩余额度（已用满 → 0）。 */
export function computeCommissionDiscount(
  commissionYuan: number,
  alreadySavedThisMonth: number,
  opts?: { discountRate?: number; capYuan?: number },
): number {
  const rate = opts?.discountRate ?? MEMBER_PERKS.commissionDiscountRate;
  const cap = opts?.capYuan ?? MEMBER_PERKS.monthlyCommissionSaveCapYuan;
  const raw = Math.max(0, Number(commissionYuan) || 0) * rate;
  const remain = Math.max(0, cap - (Number(alreadySavedThisMonth) || 0));
  return Math.round(Math.min(raw, remain) * 100) / 100;
}

/** 抵扣券熔断判定输入（互刷环/高频同设备信号由服务端聚合注入）。 */
export interface AbuseSignals {
  mutualBrushHit?: boolean;
  sameDeviceHighFreq?: boolean;
  ipVelocityHigh?: boolean;
}

export function isAbuseCircuitTripped(signals: AbuseSignals | null | undefined): boolean {
  if (!signals) return false;
  return signals.mutualBrushHit === true || signals.sameDeviceHighFreq === true || signals.ipVelocityHigh === true;
}

/** 第三方判断：熔断时会员减免与券补贴全跳过。 */
export function subsidyAllowed(opts: { isMember: boolean; tripped: boolean }): boolean {
  return opts.isMember && !opts.tripped;
}

export type VoucherType =
  | "referral_unlock"
  | "repurchase_14d"
  | "service_recovery"
  | "service_fee_waiver"
  | "reschedule_waiver";

export type FixedAmountVoucherType = Exclude<VoucherType, "service_fee_waiver" | "reschedule_waiver">;

export const VOUCHER_AMOUNTS: Record<FixedAmountVoucherType, number> = {
  referral_unlock: 15,
  repurchase_14d: 15,
  service_recovery: 10,
};

export function voucherExpiresAtIso(type: VoucherType, nowMs: number = Date.now()): string {
  const days = type === "repurchase_14d" ? 14 : type === "reschedule_waiver" ? 365 : 30;
  return new Date(nowMs + days * 86400_000).toISOString();
}

/**
 * 批20 家庭安心护航增量口径（FINAL_CONSENSUS §4）：
 * - 一人开通、全家继承（继承解析在 service 层，减免仍受月封顶 + 保底钳制双锁）；
 * - 开通即发 4 张 12 个月有效的突发改期/违约豁免卡（行前改期超限与主取消违约金双路径）；
 * - 比例免服务费券：开通当月 100%、后续每月 50%，月底过期不累加（自然月窗口幂等发一张）；
 * - 家庭会员订单质保快照 +30 天（建约时写入 terms.warrantyDays）。
 */
export const HOUSEHOLD_WARRANTY_BONUS_DAYS = 30;
export const RESCHEDULE_WAIVER_CARDS_ON_ACTIVATION = 4;
export const RESCHEDULE_WAIVER_VALIDITY_MS = 365 * 86400_000;
export const FEE_WAIVER_FIRST_MONTH_PCT = 100;
export const FEE_WAIVER_MONTHLY_PCT = 50;

/** 当月 UTC 月末瞬间（券 expires_at；月底过期不累加）。 */
export function monthEndIso(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString();
}

/** 比例免服务费券当月档位：会员起始与当前同 UTC 年月 → 100%，其后每月 50%。 */
export function monthlyFeeWaiverPct(startedAtMs: number, nowMs: number = Date.now()): number {
  const s = new Date(startedAtMs);
  const n = new Date(nowMs);
  return s.getUTCFullYear() === n.getUTCFullYear() && s.getUTCMonth() === n.getUTCMonth()
    ? FEE_WAIVER_FIRST_MONTH_PCT
    : FEE_WAIVER_MONTHLY_PCT;
}

/** 月度比例券幂等来源键（同人同月唯一，配合库内 source_ref 部分唯一索引防重发）。 */
export function feeWaiverSourceRef(userId: string, nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  const ym = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  return `family-fee-waiver:${userId}:${ym}`;
}

/** 豁免卡幂等来源键（按开通时刻 + 序号）。 */
export function rescheduleCardSourceRef(userId: string, activationMs: number, index: number): string {
  return `reschedule-card:${userId}:${activationMs}:${index}`;
}

/** 比例免服务费：对实收佣金（分）打折，抵扣不超佣金本身、绝不扣师傅基础工钱（只冲平台费）。 */
export function applyFeeWaiverPct(payableCommissionCents: number, discountPct: number | null | undefined): { discountCents: number; payableCents: number } {
  const payable = Math.max(0, Math.round(Number(payableCommissionCents) || 0));
  const pct = discountPct == null ? 0 : Math.min(100, Math.max(0, Number(discountPct) || 0));
  const discountCents = Math.min(payable, Math.round((payable * pct) / 100));
  return { discountCents, payableCents: payable - discountCents };
}

/** 临近时段判定：约定开始在窗口内（默认 24h）即属突发情形，豁免卡可触发行前改期路径。 */
export function isNearStartForWaiver(startsAtMs: number, nowMs: number = Date.now(), windowMs: number = 24 * 3600_000): boolean {
  return Number.isFinite(startsAtMs) && startsAtMs - nowMs < windowMs;
}
