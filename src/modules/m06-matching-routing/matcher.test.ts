import { describe, expect, it } from "vitest";
import {
  isInQuietWindow,
  isProviderStale,
  overloadFactor,
  parseQuietWindow,
  preferenceRejectReason,
  providerHeartbeatWindowMs,
  recentWinCoolFactor,
  staticMatchScore,
} from "./matcher";

describe("批11 matcher 纯函数：静默窗/过载/连中冷却/偏好/新算分", () => {
  it("quiet window 跨夜正确（23:00-07:00）", () => {
    expect(parseQuietWindow("23:00-07:00")).toEqual({ startMin: 1380, endMin: 420 });
    expect(isInQuietWindow(new Date(2026, 0, 1, 23, 30), "23:00-07:00")).toBe(true);
    expect(isInQuietWindow(new Date(2026, 0, 1, 3, 0), "23:00-07:00")).toBe(true);
    expect(isInQuietWindow(new Date(2026, 0, 1, 12, 0), "23:00-07:00")).toBe(false);
    expect(isInQuietWindow(new Date(2026, 0, 1, 7, 0), "23:00-07:00")).toBe(false);
    expect(isInQuietWindow(new Date(2026, 0, 1, 10, 0), "09:00-11:00")).toBe(true);
    expect(isInQuietWindow(new Date(2026, 0, 1, 10, 0), "garbage")).toBe(false);
  });

  it("overloadFactor：0-1 单全额，2 单降权，3-4 大降，>=5 出局", () => {
    expect(overloadFactor(0)).toBe(1);
    expect(overloadFactor(1)).toBe(1);
    expect(overloadFactor(2)).toBe(0.6);
    expect(overloadFactor(3)).toBe(0.35);
    expect(overloadFactor(5)).toBe(0);
  });

  it("recentWinCoolFactor：<3 全额，3-4 温和，>=5 更低", () => {
    expect(recentWinCoolFactor(2)).toBe(1);
    expect(recentWinCoolFactor(3)).toBe(0.8);
    expect(recentWinCoolFactor(6)).toBe(0.65);
  });

  it("preferenceRejectReason 逐项生效", () => {
    const now = new Date(2026, 0, 1, 12, 0);
    const base = { distanceM: 4000, demandPriceYuan: 200, now, demandHaystack: "日常保洁 保洁", providerSkills: ["日常保洁"] };
    expect(preferenceRejectReason({ isOnline: false }, base)).toBe("offline");
    expect(preferenceRejectReason({ acceptRadiusKm: 3 }, base)).toBe("beyond_radius");
    expect(preferenceRejectReason({ acceptRadiusKm: 5 }, base)).toBeNull();
    expect(preferenceRejectReason({ acceptRadiusKm: 0 }, base)).toBeNull();
    expect(preferenceRejectReason({ minBudgetYuan: 300 }, base)).toBe("below_min_budget");
    expect(preferenceRejectReason({ quietHours: "11:00-13:00" }, base)).toBe("quiet_hours");
    expect(preferenceRejectReason({ preferredOnly: true, skills: ["家电维修"] }, base)).toBe("not_preferred_category");
    expect(preferenceRejectReason({ preferredOnly: true, skills: ["日常保洁"] }, base)).toBeNull();
    expect(preferenceRejectReason({}, base)).toBeNull();
  });

  it("批13 心跳过期过滤：在线但超时窗未续期 → offline；窗内/无心跳值 → 放行", () => {
    const now = new Date(2026, 0, 1, 12, 0);
    const base = { distanceM: 1000, demandPriceYuan: 200, now, demandHaystack: "日常保洁", providerSkills: [] };
    const staleIso = new Date(now.getTime() - 31 * 60_000).toISOString();
    const freshIso = new Date(now.getTime() - 5 * 60_000).toISOString();
    expect(preferenceRejectReason({ isOnline: true, lastSeenAt: staleIso }, base)).toBe("offline");
    expect(preferenceRejectReason({ isOnline: true, lastSeenAt: freshIso }, base)).toBeNull();
    // 存量兼容：lastSeenAt 缺失/非法不判过期（未迁移环境不误伤）
    expect(preferenceRejectReason({ isOnline: true, lastSeenAt: null }, base)).toBeNull();
    expect(preferenceRejectReason({ isOnline: true, lastSeenAt: "garbage" }, base)).toBeNull();
    expect(isProviderStale(staleIso, now.getTime(), providerHeartbeatWindowMs("30"))).toBe(true);
    expect(isProviderStale(freshIso, now.getTime(), providerHeartbeatWindowMs("30"))).toBe(false);
    expect(providerHeartbeatWindowMs("45")).toBe(45 * 60_000);
    expect(providerHeartbeatWindowMs("bad")).toBe(30 * 60_000);
    expect(providerHeartbeatWindowMs(null)).toBe(30 * 60_000);
  });

  it("staticMatchScore：距离权重显著（5km 差距超过 10 信用分差距的旧碾压）", () => {
    const nearLow = staticMatchScore(60, 1, 500, 0.5);
    const farHigh = staticMatchScore(70, 1, 20000, 0.5);
    expect(nearLow).toBeGreaterThan(farHigh);
    // 同信用同距离：履约率 100% vs 0% 差 150 分
    expect(staticMatchScore(80, 1, 3000, 1) - staticMatchScore(80, 1, 3000, 0)).toBe(150);
  });
});
