import { describe, expect, it } from "vitest";
import {
  computeWarrantyRate,
  evaluateClaimCreation,
  isPendingResponseOverdue,
  remainingWarrantyDays,
  warrantyDaysFromTerms,
  warrantyExpiresAtIso,
} from "./core";
import { warrantyDaysFromPricingConfig } from "../ammo/template-config";
import { adviseWarrantyScope } from "./scope-advice";

describe("批17B 质保纯逻辑核", () => {
  it("模板质保天数归一（缺省/非法归0）", () => {
    expect(warrantyDaysFromPricingConfig({ warrantyDays: 30 })).toBe(30);
    expect(warrantyDaysFromPricingConfig({})).toBe(0);
    expect(warrantyDaysFromPricingConfig({ warrantyDays: -5 })).toBe(0);
    expect(warrantyDaysFromPricingConfig(undefined)).toBe(0);
    expect(warrantyDaysFromTerms({ warrantyDays: 15 })).toBe(15);
    expect(warrantyDaysFromTerms(JSON.stringify({ warrantyDays: 7 }))).toBe(7);
    expect(warrantyDaysFromTerms(null)).toBe(0);
  });

  it("到期时刻只认快照：stored 优先，其次 settled+天数现算，0天无质保", () => {
    const settled = "2026-12-01T00:00:00.000Z";
    expect(warrantyExpiresAtIso({ terms: { warrantyDays: 30 }, settledAt: settled })).toBe("2026-12-31T00:00:00.000Z");
    expect(
      warrantyExpiresAtIso({ terms: { warrantyDays: 30 }, settledAt: settled, storedExpiresAt: "2026-12-10T00:00:00.000Z" }),
    ).toBe("2026-12-10T00:00:00.000Z");
    expect(warrantyExpiresAtIso({ terms: { warrantyDays: 0 }, settledAt: settled })).toBeNull();
    expect(warrantyExpiresAtIso({ terms: { warrantyDays: 30 }, settledAt: null })).toBeNull();
  });

  it("剩余天数与过保判定", () => {
    const exp = "2026-12-31T00:00:00.000Z";
    expect(remainingWarrantyDays(exp, Date.parse("2026-12-21T12:00:00.000Z"))).toBe(10);
    expect(remainingWarrantyDays(exp, Date.parse("2027-01-05T00:00:00.000Z"))).toBe(0);
    expect(remainingWarrantyDays(null)).toBe(0);
  });

  it("防刷三锁：窗外拦截、在途拦截、累计2次拦截", () => {
    expect(evaluateClaimCreation({ withinWarranty: false, existingStatuses: [] }).ok).toBe(false);
    const inflight = evaluateClaimCreation({ withinWarranty: true, existingStatuses: ["accepted"] });
    expect(!inflight.ok && inflight.code).toBe("WARRANTY_IN_FLIGHT");
    const limited = evaluateClaimCreation({ withinWarranty: true, existingStatuses: ["completed", "closed_out_of_scope"] });
    expect(!limited.ok && limited.code).toBe("WARRANTY_LIMIT");
    expect(evaluateClaimCreation({ withinWarranty: true, existingStatuses: ["completed"] }).ok).toBe(true);
  });

  it("48h 超时判定只认 pending_response", () => {
    const past = new Date(Date.now() - 1000).toISOString();
    const future = new Date(Date.now() + 3600_000).toISOString();
    expect(isPendingResponseOverdue({ status: "pending_response", response_deadline: past }, Date.now())).toBe(true);
    expect(isPendingResponseOverdue({ status: "pending_response", response_deadline: future }, Date.now())).toBe(false);
    expect(isPendingResponseOverdue({ status: "accepted", response_deadline: past }, Date.now())).toBe(false);
  });

  it("名片履约率只认已定案单（申辩中/判超范围不计）", () => {
    expect(computeWarrantyRate(["completed", "completed", "rejected_unjustified"])).toEqual({
      fulfilled: 2, breached: 1, total: 3, rate: 67,
    });
    expect(computeWarrantyRate(["disputed_scope", "closed_out_of_scope"])).toEqual({
      fulfilled: 0, breached: 0, total: 0, rate: null,
    });
    expect(computeWarrantyRate([]).rate).toBeNull();
  });
});

describe("批17B 超范围申辩 AI 初审建议", () => {
  it("明确超范围主张 → uphold_scope", () => {
    const a = adviseWarrantyScope({
      contractCategory: "同城跑腿",
      claimReason: "取件时发现贵重文件被压坏了",
      providerReason: "这属于新损坏，超出原合同跑腿范围，与本次配送无关",
      customerPhotoCount: 1,
      providerPhotoCount: 1,
    });
    expect(a.recommendation).toBe("uphold_scope");
    expect(a.score).toBeGreaterThanOrEqual(65);
  });

  it("原问题复发主张 → in_warranty", () => {
    const a = adviseWarrantyScope({
      contractCategory: "家电维修",
      claimReason: "维修后三天又漏水了，同一处问题复发",
      providerReason: "我看看再说",
      customerPhotoCount: 1,
      providerPhotoCount: 1,
    });
    expect(a.recommendation).toBe("in_warranty");
  });

  it("信号不足 → manual 人工复核", () => {
    const a = adviseWarrantyScope({
      contractCategory: "日常保洁",
      claimReason: "感觉没打扫干净",
      providerReason: "当时已经按约定做完了",
      customerPhotoCount: 1,
      providerPhotoCount: 0,
    });
    expect(a.recommendation).toBe("manual");
  });
});
