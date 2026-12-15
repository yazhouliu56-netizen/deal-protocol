/**
 * 批15 物理防报复策略纯函数（服务端页面/接口/前端共用同一口径）：
 * - 结案 24h 后（无 OPEN 争议）精确门牌自动隐藏；拉黑瞬间 0 秒隐藏；
 * - 结案 48h 后（无未决争议）聊天封锁为只读；拉黑即时锁死。
 * settled_at 为结案权威时间戳（迁移回填存量 SETTLED 行的 updated_at）。
 */
export const ADDRESS_HIDE_AFTER_MS = 24 * 3600_000;
export const CHAT_LOCK_AFTER_MS = 48 * 3600_000;

export interface SafetyPolicyInput {
  fundStatus?: string | null;
  settledAt?: string | null;
  disputeStatus?: string | null;
  blockedEither?: boolean;
  nowMs?: number;
}

function ageOver(settledAt: string | null | undefined, thresholdMs: number, nowMs: number): boolean {
  if (!settledAt) return false;
  const t = Date.parse(settledAt);
  if (!Number.isFinite(t)) return false;
  return nowMs - t >= thresholdMs;
}

function hasOpenDispute(disputeStatus?: string | null): boolean {
  return disputeStatus === "OPEN";
}

/** 门牌是否应隐藏（SETTLED 满 24h 且无未决争议，或被拉黑即时）。争议重开后恢复可见直至争议关闭再计（以 settled_at 为准的保守口径）。 */
export function isAddressHidden(input: SafetyPolicyInput): boolean {
  if (input.blockedEither) return true;
  if (input.fundStatus !== "SETTLED") return false;
  if (hasOpenDispute(input.disputeStatus)) return false;
  return ageOver(input.settledAt, ADDRESS_HIDE_AFTER_MS, input.nowMs ?? Date.now());
}

/** 聊天是否应锁死（SETTLED/CANCELLED 满 48h 且无未决争议，或拉黑）。 */
export function isChatLocked(input: SafetyPolicyInput): boolean {
  if (input.blockedEither) return true;
  const fund = input.fundStatus ?? "";
  if (fund !== "SETTLED" && fund !== "CANCELLED") return false;
  if (hasOpenDispute(input.disputeStatus)) return false;
  return ageOver(input.settledAt, CHAT_LOCK_AFTER_MS, input.nowMs ?? Date.now());
}

/**
 * RideCheck 超时判定（纯函数）：开工后超过预计结束 +30 分钟宽限且无更新的报平安 → 应探询。
 * expectedEnd = stageEnteredAt + max(durationMinutes, 120 分钟)（缺省时长回落 4 小时）。
 */
export function rideExpectedEndMs(stageEnteredAt: string | null | undefined, durationMinutes?: number | null): number | null {
  if (!stageEnteredAt) return null;
  const start = Date.parse(stageEnteredAt);
  if (!Number.isFinite(start)) return null;
  const dur = typeof durationMinutes === "number" && Number.isFinite(durationMinutes) && durationMinutes > 0 ? durationMinutes : 240;
  return start + Math.max(dur, 120) * 60_000;
}

export function isRideOverdue(input: {
  stageEnteredAt?: string | null;
  durationMinutes?: number | null;
  lastCheckinMs?: number | null;
  nowMs?: number;
}): boolean {
  const expectedEnd = rideExpectedEndMs(input.stageEnteredAt, input.durationMinutes);
  if (expectedEnd == null) return false;
  const nowMs = input.nowMs ?? Date.now();
  if (nowMs <= expectedEnd + 30 * 60_000) return false;
  const last = input.lastCheckinMs ?? null;
  return last == null || last <= expectedEnd;
}

/** 展示批次是否到期生成：累计 ≥5 条待上墙，或最老一条超过 14 天。 */
export function isDisplayBatchDue(
  pendingCount: number,
  oldestPendingAtMs: number | null,
  nowMs: number,
): boolean {
  if (pendingCount >= 5) return true;
  if (oldestPendingAtMs != null && Number.isFinite(oldestPendingAtMs)) {
    return nowMs - oldestPendingAtMs >= 14 * 24 * 3600_000;
  }
  return false;
}
