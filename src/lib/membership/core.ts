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

export type VoucherType = "referral_unlock" | "repurchase_14d" | "service_recovery";

export const VOUCHER_AMOUNTS: Record<VoucherType, number> = {
  referral_unlock: 15,
  repurchase_14d: 15,
  service_recovery: 10,
};

export function voucherExpiresAtIso(type: VoucherType, nowMs: number = Date.now()): string {
  const days = type === "repurchase_14d" ? 14 : 30;
  return new Date(nowMs + days * 86400_000).toISOString();
}
