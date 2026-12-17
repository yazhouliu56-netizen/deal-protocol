import { describe, expect, it } from "vitest";
import {
  computeCommissionDiscount,
  isAbuseCircuitTripped,
  MEMBER_PERKS,
  monthWindowStartIso,
  NORMAL_PERKS,
  subsidyAllowed,
  voucherExpiresAtIso,
  VOUCHER_AMOUNTS,
} from "./core";
import { resolveVisionRoute } from "@/lib/ai/vision-router";
import { MAP_STYLE_URL, MAP_STYLE_URL_CN, resolveMapStyleUrl } from "@/base/geo/mapConfig";

describe("批19C 会员封顶与熔断", () => {
  it("抽佣减免 2.5% 且月封顶 ¥150：达顶停减、部分额度只给剩余", () => {
    expect(computeCommissionDiscount(200, 0)).toBe(5);
    expect(computeCommissionDiscount(200, 149)).toBe(1);
    expect(computeCommissionDiscount(200, 150)).toBe(0);
    expect(computeCommissionDiscount(99999, 0)).toBe(150);
  });

  it("互刷/同设备高频熔断 → 减免与券全跳过", () => {
    expect(isAbuseCircuitTripped({ mutualBrushHit: true })).toBe(true);
    expect(isAbuseCircuitTripped({ sameDeviceHighFreq: true })).toBe(true);
    expect(isAbuseCircuitTripped({ ipVelocityHigh: true })).toBe(true);
    expect(isAbuseCircuitTripped({})).toBe(false);
    expect(isAbuseCircuitTripped(null)).toBe(false);
    expect(subsidyAllowed({ isMember: true, tripped: true })).toBe(false);
    expect(subsidyAllowed({ isMember: true, tripped: false })).toBe(true);
  });

  it("额度硬上限：会员 10/8/20，普通 3/2/10（绝不无限）", () => {
    expect(MEMBER_PERKS.weeklyFreePosts).toBe(10);
    expect(MEMBER_PERKS.weeklyBuddyFree).toBe(8);
    expect(MEMBER_PERKS.liveDailySessions).toBe(20);
    expect(NORMAL_PERKS.weeklyFreePosts).toBe(3);
  });

  it("月窗口为每月 1 号 UTC；三类券金额与有效期", () => {
    expect(monthWindowStartIso(Date.parse("2026-12-16T10:00:00.000Z"))).toBe("2026-12-01T00:00:00.000Z");
    expect(VOUCHER_AMOUNTS).toEqual({ referral_unlock: 15, repurchase_14d: 15, service_recovery: 10 });
    const now = Date.parse("2026-12-16T00:00:00.000Z");
    expect(Date.parse(voucherExpiresAtIso("repurchase_14d", now)) - now).toBe(14 * 86400_000);
    expect(Date.parse(voucherExpiresAtIso("referral_unlock", now)) - now).toBe(30 * 86400_000);
  });
});

describe("批19C 区域配置开关", () => {
  it("视觉路由 auto 优先国产（有 key），缺省回落 Gemini", () => {
    expect(resolveVisionRoute({}).provider).toBe("gemini");
    expect(resolveVisionRoute({ DASHSCOPE_API_KEY: "k" }).provider).toBe("qwen_vl");
    expect(resolveVisionRoute({ ZHIPU_API_KEY: "k" }).provider).toBe("glm_4v");
    expect(resolveVisionRoute({ VISION_PROVIDER: "gemini", DASHSCOPE_API_KEY: "k" }).provider).toBe("gemini");
    expect(resolveVisionRoute({ DASHSCOPE_API_KEY: "k" }).region).toBe("cn");
  });

  it("地图区域开关：cn 切高德瓦片，缺省保持 OpenFreeMap", () => {
    expect(resolveMapStyleUrl({})).toBe(MAP_STYLE_URL);
    expect(resolveMapStyleUrl({ NEXT_PUBLIC_MAP_REGION: "cn" })).toBe(MAP_STYLE_URL_CN);
    expect(resolveMapStyleUrl({ NEXT_PUBLIC_MAP_REGION: " CN " })).toBe(MAP_STYLE_URL_CN);
  });
});
