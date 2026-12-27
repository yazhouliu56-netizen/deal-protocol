import { describe, expect, it } from "vitest";
import {
  computeLeaderSplitCents,
  computePromoFeeCents,
  isSelfMatch,
  isWithinCultivation,
  normalizeCapabilities,
  PARTNER_MAX_SPLIT_PCT,
  validateSplitPct,
} from "./core";

describe("批20 合作组织纯口径", () => {
  it("内部分配上限 ≤15%：15 可签、超限/负数/非法拒签，推荐参考 10%", () => {
    expect(PARTNER_MAX_SPLIT_PCT).toBe(15);
    expect(validateSplitPct(10)).toEqual({ ok: true, pct: 10 });
    expect(validateSplitPct(15)).toEqual({ ok: true, pct: 15 });
    expect(validateSplitPct(15.01).ok).toBe(false);
    expect(validateSplitPct(20).ok).toBe(false);
    expect(validateSplitPct(-1).ok).toBe(false);
    expect(validateSplitPct("abc").ok).toBe(false);
  });

  it("能力勾选归一：仅 promotion/team_management，去重过滤非法", () => {
    expect(normalizeCapabilities(["promotion", "promotion", "hacked", "team_management"])).toEqual(["promotion", "team_management"]);
    expect(normalizeCapabilities("promotion")).toEqual([]);
    expect(normalizeCapabilities(undefined)).toEqual([]);
  });

  it("拆账守恒：净得 ¥100 ×10% → 团队长 ¥10、队员 ¥90；超上限钳 15%", () => {
    expect(computeLeaderSplitCents(10000, 10)).toEqual({ leaderCents: 1000, memberCents: 9000 });
    expect(computeLeaderSplitCents(10000, 20)).toEqual({ leaderCents: 1500, memberCents: 8500 });
    expect(computeLeaderSplitCents(0, 10)).toEqual({ leaderCents: 0, memberCents: 0 });
  });

  it("推广费 = 实收佣金 ×20%（可配比例）", () => {
    expect(computePromoFeeCents(10000, 20)).toBe(2000);
    expect(computePromoFeeCents(10000)).toBe(2000);
    expect(computePromoFeeCents(333, 20)).toBe(67);
  });

  it("培育期：90 天内且前 10 单内；任一边界先到即止；0 = 该维度不设窗", () => {
    const t0 = Date.parse("2026-12-01T00:00:00.000Z");
    const day = 86400_000;
    expect(isWithinCultivation({ orgCreatedAtMs: t0, nowMs: t0 + 30 * day, attributedOrderCount: 3 })).toBe(true);
    expect(isWithinCultivation({ orgCreatedAtMs: t0, nowMs: t0 + 91 * day, attributedOrderCount: 3 })).toBe(false);
    expect(isWithinCultivation({ orgCreatedAtMs: t0, nowMs: t0 + 30 * day, attributedOrderCount: 10 })).toBe(false);
    expect(isWithinCultivation({ orgCreatedAtMs: t0, nowMs: t0 + 30 * day, attributedOrderCount: 99, cultivationDays: 0, cultivationMaxOrders: 0 })).toBe(true);
    expect(isWithinCultivation({ orgCreatedAtMs: t0, nowMs: t0 + 30 * day, attributedOrderCount: 5, cultivationDays: 0, cultivationMaxOrders: 3 })).toBe(false);
  });

  it("自撮合同组织防刷：同人/同组织/发单方属服务方组织均命中；无关双方不命中", () => {
    expect(isSelfMatch({ demanderId: "u1", providerId: "u1" })).toBe(true);
    expect(isSelfMatch({ demanderId: "u1", providerId: "u2", demandPartnerOrgId: "org1", supplyPartnerOrgId: "org1" })).toBe(true);
    expect(isSelfMatch({ demanderId: "u1", providerId: "u2", supplyPartnerOrgId: "org1", demanderOrgIds: ["org1"] })).toBe(true);
    expect(isSelfMatch({ demanderId: "u1", providerId: "u2", supplyPartnerOrgId: "org1", demanderOrgIds: ["org2"] })).toBe(false);
    expect(isSelfMatch({ demanderId: "u1", providerId: "u2" })).toBe(false);
    expect(isSelfMatch({ demanderId: "u1", providerId: "u2", demandPartnerOrgId: "org1", supplyPartnerOrgId: null })).toBe(false);
  });
});
