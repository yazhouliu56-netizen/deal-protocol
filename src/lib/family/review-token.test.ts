import { describe, expect, it } from "vitest";
import { buildFamilyReviewDto } from "./review-token";

const NOW = Date.parse("2026-12-16T10:00:00.000Z");
const validToken = { expires_at: new Date(NOW + 86_400_000).toISOString(), revoked_at: null, confirmed_at: null };

const contract = {
  id: "c-1",
  amount: 200,
  fund_status: "PENDING_HELD",
  provider_verified: true,
  terms: {
    title: "厨房保洁",
    category: "家政保洁",
    startsAt: "2026-12-20 09:00",
    bizParams: { area: "望京商圈", exactAddress: "北京市朝阳区望京街1号3单元502", onlineOnly: false },
    stages: [{ title: "整单交付", amountYuan: 200 }],
  },
};

describe("批19A 子女只读把关摘要（零 PII）", () => {
  it("只出类目/金额/阶段/脱敏商圈，绝不含精确门牌与联系方式", () => {
    const dto = buildFamilyReviewDto(validToken, contract, NOW);
    expect(dto.valid).toBe(true);
    expect(dto.amountYuan).toBe(200);
    expect(dto.publicArea).toBe("望京商圈");
    const serialized = JSON.stringify(dto);
    expect(serialized).not.toContain("望京街1号");
    expect(serialized).not.toContain("502");
    expect(serialized).not.toContain("@");
    expect(dto.providerVerified).toBe(true);
  });

  it("过期/撤销/结案作废；无令牌行无效", () => {
    expect(buildFamilyReviewDto(null, contract, NOW)).toMatchObject({ valid: false, reason: "not_found" });
    expect(
      buildFamilyReviewDto({ ...validToken, expires_at: new Date(NOW - 1000).toISOString() }, contract, NOW),
    ).toMatchObject({ valid: false, reason: "expired" });
    expect(
      buildFamilyReviewDto({ ...validToken, revoked_at: new Date(NOW).toISOString() }, contract, NOW),
    ).toMatchObject({ valid: false, reason: "revoked" });
    expect(buildFamilyReviewDto(validToken, { ...contract, fund_status: "SETTLED" }, NOW)).toMatchObject({
      valid: false,
      reason: "closed",
    });
    expect(buildFamilyReviewDto(validToken, { ...contract, fund_status: "CANCELLED" }, NOW).valid).toBe(false);
  });
});
