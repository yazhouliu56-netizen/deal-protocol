import { describe, expect, it } from "vitest";
import { isAddressHidden, isChatLocked, isDisplayBatchDue, isRideOverdue, rideExpectedEndMs } from "./policy";

const NOW = Date.parse("2026-09-03T12:00:00.000Z");
const hoursAgo = (h: number) => new Date(NOW - h * 3600_000).toISOString();

describe("批15 安全策略纯函数", () => {
  it("门牌：结案 24h 后隐藏（除非争议未决），拉黑 0 秒隐藏，未结案不隐藏", () => {
    expect(isAddressHidden({ fundStatus: "SETTLED", settledAt: hoursAgo(25), nowMs: NOW })).toBe(true);
    expect(isAddressHidden({ fundStatus: "SETTLED", settledAt: hoursAgo(23), nowMs: NOW })).toBe(false);
    expect(isAddressHidden({ fundStatus: "SETTLED", settledAt: hoursAgo(30), disputeStatus: "OPEN", nowMs: NOW })).toBe(false);
    expect(isAddressHidden({ fundStatus: "HELD", settledAt: hoursAgo(100), nowMs: NOW })).toBe(false);
    expect(isAddressHidden({ fundStatus: "SETTLED", settledAt: hoursAgo(1), blockedEither: true, nowMs: NOW })).toBe(true);
    expect(isAddressHidden({ fundStatus: "SETTLED", settledAt: null, nowMs: NOW })).toBe(false);
  });

  it("锁聊：结案/作废 48h 后锁死，争议未决不锁，拉黑即时锁", () => {
    expect(isChatLocked({ fundStatus: "SETTLED", settledAt: hoursAgo(49), nowMs: NOW })).toBe(true);
    expect(isChatLocked({ fundStatus: "SETTLED", settledAt: hoursAgo(47), nowMs: NOW })).toBe(false);
    expect(isChatLocked({ fundStatus: "CANCELLED", settledAt: hoursAgo(49), nowMs: NOW })).toBe(true);
    expect(isChatLocked({ fundStatus: "SETTLED", settledAt: hoursAgo(72), disputeStatus: "OPEN", nowMs: NOW })).toBe(false);
    expect(isChatLocked({ fundStatus: "HELD", blockedEither: true, nowMs: NOW })).toBe(true);
  });

  it("RideCheck：预计结束+30 分钟宽限且无更新报平安才探询", () => {
    const start = new Date(NOW - 5 * 3600_000).toISOString(); // 5 小时前开工，默认时长 4h → 1h 前到期
    expect(isRideOverdue({ stageEnteredAt: start, nowMs: NOW })).toBe(true);
    expect(isRideOverdue({ stageEnteredAt: start, lastCheckinMs: NOW - 10 * 60000, nowMs: NOW })).toBe(false);
    expect(isRideOverdue({ stageEnteredAt: new Date(NOW - 3600_000).toISOString(), nowMs: NOW })).toBe(false);
    expect(isRideOverdue({ stageEnteredAt: "garbage", nowMs: NOW })).toBe(false);
    const end = rideExpectedEndMs(start, 60);
    expect(end != null && end - Date.parse(start)).toBe(120 * 60000); // 时长下限 120 分钟
    const end2 = rideExpectedEndMs(start, 600);
    expect(end2 != null && end2 - Date.parse(start)).toBe(600 * 60000);
  });

  it("批次到期：满 5 条或最老超 14 天", () => {
    expect(isDisplayBatchDue(5, NOW - 1000, NOW)).toBe(true);
    expect(isDisplayBatchDue(4, NOW - 1000, NOW)).toBe(false);
    expect(isDisplayBatchDue(2, NOW - 15 * 24 * 3600_000, NOW)).toBe(true);
    expect(isDisplayBatchDue(2, NOW - 13 * 24 * 3600_000, NOW)).toBe(false);
    expect(isDisplayBatchDue(0, null, NOW)).toBe(false);
  });
});
