import { describe, expect, it } from "vitest";
import {
  computeQualityBonusYuan,
  countLowAttitudeReviews,
  meetsQualityBonus,
  servicePromiseFactor,
  shouldRequireServicePromise,
} from "./quality-incentive";

describe("批19A 全优返佣门（平台让利，不克扣单笔工资）", () => {
  it("三维全 ≥4.8 且无近期违约才达标；任一维度缺失/违约不达标", () => {
    expect(meetsQualityBonus({ avgPunctuality: 4.8, avgProfessionalism: 5, avgCleanliness: 4.9 }, 0)).toBe(true);
    expect(meetsQualityBonus({ avgPunctuality: 4.7, avgProfessionalism: 5, avgCleanliness: 5 }, 0)).toBe(false);
    expect(meetsQualityBonus({ avgPunctuality: null, avgProfessionalism: 5, avgCleanliness: 5 }, 0)).toBe(false);
    expect(meetsQualityBonus({ avgPunctuality: 5, avgProfessionalism: 5, avgCleanliness: 5 }, 1)).toBe(false);
  });

  it("返佣金额 = 本批成交额 × 2%（率钳制 0..10%，非法额剔除）", () => {
    expect(computeQualityBonusYuan([200, 300], 0.02)).toBe(10);
    expect(computeQualityBonusYuan([1000], 0.5)).toBe(100);
    expect(computeQualityBonusYuan([-50, NaN, 100], 0.02)).toBe(2);
    expect(computeQualityBonusYuan([], 0.02)).toBe(0);
  });
});

describe("批19A 低礼仪内部治理（信息迷雾：只计数不泄单笔）", () => {
  it("近 5 笔中专业/整洁 <3 ≥2 次触发承诺门；一行多项低只计 1 次", () => {
    const rows = [
      { rating_professionalism: 2, rating_cleanliness: 2 },
      { rating_professionalism: 5, rating_cleanliness: 5 },
      { rating_professionalism: 5, rating_cleanliness: 1 },
      { rating_professionalism: 4, rating_cleanliness: 4 },
      { rating_professionalism: 5, rating_cleanliness: 5 },
    ];
    expect(countLowAttitudeReviews(rows)).toBe(2);
    expect(shouldRequireServicePromise(rows)).toBe(true);
    expect(shouldRequireServicePromise(rows.slice(1))).toBe(false);
  });

  it("窗口外低分不计；承诺待确认期派单乘子 0.5，确认后恢复 1", () => {
    const rows = [
      { rating_professionalism: 5, rating_cleanliness: 5 },
      { rating_professionalism: 5, rating_cleanliness: 5 },
      { rating_professionalism: 5, rating_cleanliness: 5 },
      { rating_professionalism: 5, rating_cleanliness: 5 },
      { rating_professionalism: 5, rating_cleanliness: 5 },
      { rating_professionalism: 1, rating_cleanliness: 1 },
      { rating_professionalism: 1, rating_cleanliness: 1 },
    ];
    expect(shouldRequireServicePromise(rows)).toBe(false);
    expect(servicePromiseFactor(true)).toBe(0.5);
    expect(servicePromiseFactor(false)).toBe(1);
    expect(servicePromiseFactor(null)).toBe(1);
  });
});
