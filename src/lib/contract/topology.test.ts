import { describe, expect, it } from "vitest";
import {
  buddyDepositRequired,
  buddyDepositYuan,
  buddyFreeQuota,
  clampSlots,
  detectBuddyPromo,
  normalizeTopologyMode,
  splitShareAmounts,
  weekWindowStartIso,
} from "./topology";

describe("批19C 多席位拓扑纯口径", () => {
  it("模式归一默认 1:1；席位数钳 1..20", () => {
    expect(normalizeTopologyMode("one_to_many")).toBe("one_to_many");
    expect(normalizeTopologyMode("buddy_meetup")).toBe("buddy_meetup");
    expect(normalizeTopologyMode("garbage")).toBe("one_to_one");
    expect(normalizeTopologyMode(undefined)).toBe("one_to_one");
    expect(clampSlots(0)).toBe(1);
    expect(clampSlots(99)).toBe(20);
  });

  it("份额拆分总和守恒（余数归首席）", () => {
    const parts = splitShareAmounts(100, 3);
    expect(parts.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 2);
    expect(parts[0]).toBeGreaterThanOrEqual(parts[1]);
    expect(splitShareAmounts(200, 1)).toEqual([200]);
    expect(splitShareAmounts(0.01, 2).reduce((a, b) => a + b, 0)).toBeCloseTo(0.01, 2);
  });

  it("守约金钳 ¥1~¥5；免费额度普通 2/会员 8 且绝不无限", () => {
    expect(buddyDepositYuan(999)).toBe(5);
    expect(buddyDepositYuan(0)).toBe(1);
    expect(buddyDepositYuan("x")).toBe(2);
    expect(buddyFreeQuota(false)).toBe(2);
    expect(buddyFreeQuota(true)).toBe(8);
  });

  it("搭子广告拦截：公众号/楼盘/引流词命中；正常遛狗文案放行", () => {
    expect(detectBuddyPromo("想找人遛狗，晚上公园见，AA 咖啡").hit).toBe(false);
    expect(detectBuddyPromo("关注公众号领资料，扫码进群").hit).toBe(true);
    expect(detectBuddyPromo("新开楼盘样板间开放").labels).toContain("房产推广");
    expect(detectBuddyPromo("加微信私聊").hit).toBe(true);
  });

  it("搭子免费额度耗尽后须交 ¥1 诚意金（普通 2 / 会员 8，绝不无限免费）", () => {
    expect(buddyDepositRequired({ usedThisWeek: 1, quota: buddyFreeQuota(false), hasPaidDeposit: false })).toBe(false);
    expect(buddyDepositRequired({ usedThisWeek: 2, quota: buddyFreeQuota(false), hasPaidDeposit: false })).toBe(true);
    expect(buddyDepositRequired({ usedThisWeek: 2, quota: buddyFreeQuota(false), hasPaidDeposit: true })).toBe(false);
    expect(buddyDepositRequired({ usedThisWeek: 7, quota: buddyFreeQuota(true), hasPaidDeposit: false })).toBe(false);
    expect(buddyDepositRequired({ usedThisWeek: 8, quota: buddyFreeQuota(true), hasPaidDeposit: false })).toBe(true);
  });

  it("周窗口为周一 UTC 起始", () => {
    expect(weekWindowStartIso(Date.parse("2026-12-16T10:00:00.000Z"))).toBe("2026-12-14T00:00:00.000Z");
  });
});
