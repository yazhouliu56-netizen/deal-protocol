import { describe, expect, it } from "vitest";
import {
  assistDecayFactor,
  buildMarketHint,
  cityBeatPercentile,
  computeBoostAssist,
  computePerfPayouts,
  detectClosedCircle,
  detectSmallRapidPairs,
  isPerfectEligible,
  synthesizeMarket,
  waterValveForBalance,
  weekOfMs,
} from "./core";
import { evidenceVisibility, isRemoteTerms, revisionAllowance } from "@/lib/remote/core";

describe("批21 供给绩效动态分配（无单人封顶、首单即参）", () => {
  it("单人首单拿满全池（无 40% 上限）", () => {
    const lines = computePerfPayouts(100, [{ providerId: "p1", gmvYuan: 200 }]);
    expect(lines).toEqual([{ providerId: "p1", amountYuan: 100, orderCount: 1, totalGmvYuan: 200 }]);
  });

  it("按成交额占比分配、剔除单不计分母", () => {
    const lines = computePerfPayouts(90, [
      { providerId: "p1", gmvYuan: 100 },
      { providerId: "p2", gmvYuan: 200 },
      { providerId: "p3", gmvYuan: 700, excluded: true },
    ]);
    const by = Object.fromEntries(lines.map((l) => [l.providerId, l.amountYuan]));
    expect(by.p1).toBeCloseTo(30, 2);
    expect(by.p2).toBeCloseTo(60, 2);
    expect(by.p3).toBeUndefined();
  });

  it("池为空或无完美单回空", () => {
    expect(computePerfPayouts(0, [{ providerId: "p", gmvYuan: 1 }])).toEqual([]);
    expect(computePerfPayouts(10, [])).toEqual([]);
  });
});

describe("批21 完美单口径与闭环互刷识别", () => {
  it("五星无担责争议为完美单；无责申诉保护单放行；担责争议/低星/未结算不入", () => {
    expect(isPerfectEligible({ fundStatus: "SETTLED", customerRating: 5, sustainedFault: false })).toBe(true);
    expect(isPerfectEligible({ fundStatus: "SETTLED", customerRating: 2, sustainedFault: true, appealProtected: true })).toBe(true);
    expect(isPerfectEligible({ fundStatus: "SETTLED", customerRating: 5, sustainedFault: true })).toBe(false);
    expect(isPerfectEligible({ fundStatus: "SETTLED", customerRating: 4, sustainedFault: false })).toBe(false);
    expect(isPerfectEligible({ fundStatus: "HELD", customerRating: 5, sustainedFault: false })).toBe(false);
  });

  it("近30天≥5单且≤3对手方头部≥80%判闭环；正常分散不判", () => {
    const now = Date.parse("2026-12-29T00:00:00.000Z");
    const mk = (customerId: string) => ({ customerId, settledAtMs: now - 86400_000 });
    expect(detectClosedCircle([mk("a"), mk("a"), mk("a"), mk("b"), mk("b")], now)).toBe(true);
    expect(detectClosedCircle([mk("a"), mk("b"), mk("c"), mk("d"), mk("e")], now)).toBe(false);
    expect(detectClosedCircle([mk("a"), mk("a"), mk("a"), mk("b")], now)).toBe(false);
    expect(detectClosedCircle([mk("a"), mk("a"), mk("a"), mk("a"), mk("b"), mk("c"), mk("d")], now)).toBe(false);
  });
});

describe("批21 需求助力水位阀", () => {
  it("<¥1 暂停；偏浅收窄 0.5~0.8；充盈放大 1.2~1.5", () => {
    expect(waterValveForBalance(0).paused).toBe(true);
    expect(waterValveForBalance(0.5).paused).toBe(true);
    expect(waterValveForBalance(5).multiplier).toBe(0.5);
    expect(waterValveForBalance(30).multiplier).toBe(0.65);
    expect(waterValveForBalance(80).multiplier).toBe(0.8);
    expect(waterValveForBalance(300).multiplier).toBe(1);
    expect(waterValveForBalance(1000).multiplier).toBe(1.2);
    expect(waterValveForBalance(6000).multiplier).toBe(1.5);
  });
});

describe("批21 需求助力算法", () => {
  const base = { remainingYuan: 100, balanceYuan: 1000, rng01: 0.5 };

  it("空停：余量不足 ¥1 立即暂停，金额 0", () => {
    const r = computeBoostAssist({ ...base, balanceYuan: 0.5 });
    expect(r.paused).toBe(true);
    expect(r.amountYuan).toBe(0);
  });

  it("普通老友基础砍减 = 剩余 × 5% × 水位阀", () => {
    const r = computeBoostAssist({ ...base, buyerSettledOrdersBefore: 9 });
    expect(r.amountYuan).toBeCloseTo(6, 2);
    expect(r.critKind).toBe("none");
  });

  it("老友衰减随次数下行；同家庭衰减减半（同次数下家庭因子更高）", () => {
    const plain = assistDecayFactor(4, false);
    const home = assistDecayFactor(4, true);
    expect(home).toBeGreaterThan(plain);
    expect(assistDecayFactor(0, false)).toBe(1);
    expect(assistDecayFactor(99, false)).toBe(0.15);
    const a = computeBoostAssist({ ...base, helperWeekAssistCount: 4, buyerSettledOrdersBefore: 9 });
    const b = computeBoostAssist({ ...base, helperWeekAssistCount: 4, sameHousehold: true, buyerSettledOrdersBefore: 9 });
    expect(b.amountYuan).toBeGreaterThan(a.amountYuan);
  });

  it("新手前 3 单高甜：加成 1.5×；第 4 单起无加成", () => {
    const n = computeBoostAssist({ ...base, buyerSettledOrdersBefore: 2 });
    expect(n.noviceBoost).toBe(true);
    expect(n.amountYuan).toBeCloseTo(9, 2);
    const old = computeBoostAssist({ ...base, buyerSettledOrdersBefore: 3 });
    expect(old.noviceBoost).toBe(false);
    expect(old.amountYuan).toBeCloseTo(6, 2);
  });

  it("新实名亲友必砍（水位收窄时也有保底砍减）", () => {
    const r = computeBoostAssist({ remainingYuan: 100, balanceYuan: 5, helperNewRealname: true, helperWeekAssistCount: 9, buyerSettledOrdersBefore: 9, rng01: 0.5 });
    expect(r.amountYuan).toBeGreaterThan(0);
  });

  it("⚡暴击翻倍：双倍档掷点金额翻倍", () => {
    const normal = computeBoostAssist({ ...base, buyerSettledOrdersBefore: 9, rng01: 0.5 });
    const crit = computeBoostAssist({ ...base, buyerSettledOrdersBefore: 9, rng01: 0.03 });
    expect(crit.critKind).toBe("double");
    expect(crit.amountYuan).toBeCloseTo(normal.amountYuan * 2, 2);
  });

  it("🎉极稀有全单：砍至剩余全额，但单笔绝不超 ¥4,999", () => {
    const r = computeBoostAssist({ remainingYuan: 8000, balanceYuan: 9000, buyerSettledOrdersBefore: 9, rng01: 0.001 });
    expect(r.critKind).toBe("free");
    expect(r.amountYuan).toBe(4999);
    const small = computeBoostAssist({ remainingYuan: 120, balanceYuan: 9000, buyerSettledOrdersBefore: 9, rng01: 0.001 });
    expect(small.amountYuan).toBe(120);
  });

  it("金额不超账本余额与剩余未减额", () => {
    const r = computeBoostAssist({ remainingYuan: 10, balanceYuan: 2, buyerSettledOrdersBefore: 0, rng01: 0.5 });
    expect(r.amountYuan).toBeLessThanOrEqual(2);
  });
});

describe("批21 MIT 超越百分比与合成行情", () => {
  it("超越百分比只按给定（批次快照）均值计算", () => {
    expect(cityBeatPercentile(4.8, [4.0, 4.5, 5.0, 4.2])).toBe(75);
    expect(cityBeatPercentile(0, [4.0, 4.5])).toBeNull();
    expect(cityBeatPercentile(4.8, [4.0])).toBeNull();
  });

  it("样本不足合成行情：城市能级与类目常识自动生成", () => {
    const tier1 = synthesizeMarket({ categoryText: "家电维修", cityTier: "一线" });
    const tier3 = synthesizeMarket({ categoryText: "家电维修", cityTier: "三线" });
    expect(tier1.source).toBe("synthesized");
    expect(tier1.marketYuan).toBeGreaterThan(tier3.marketYuan);
    expect(tier1.p25).toBeLessThan(tier1.p50);
    expect(tier1.p75).toBeGreaterThan(tier1.p50);
    const byCity = synthesizeMarket({ categoryText: "日常保洁", cityName: "北京" });
    expect(byCity.marketYuan).toBeGreaterThan(0);
  });

  it("比价提示一句话含预算相对位置", () => {
    const hint = buildMarketHint({ p25: 100, p50: 200, p75: 300, marketYuan: 200 }, 50);
    expect(hint).toContain("低于行情");
    expect(buildMarketHint(null, 100)).toBeNull();
  });
});

describe("批21 纯线上水印预览锁与 3 次修改上限", () => {
  it("纯线上未放款锁定水印预览、禁下载；放款后解锁原文件", () => {
    expect(evidenceVisibility({ isRemote: true, acceptedAndPaid: false })).toMatchObject({ watermarkLocked: true, canDownloadOriginal: false });
    expect(evidenceVisibility({ isRemote: true, acceptedAndPaid: true })).toMatchObject({ watermarkLocked: false, canDownloadOriginal: true });
    expect(evidenceVisibility({ isRemote: false, acceptedAndPaid: false }).canDownloadOriginal).toBe(true);
  });

  it("免费修改默认 3 次，递减至 0 后不可再免费改", () => {
    expect(revisionAllowance({ isRemote: true })).toMatchObject({ maxFree: 3, used: 0, remaining: 3, canReviseFree: true });
    expect(revisionAllowance({ isRemote: true, maxFreeRevisions: 3, revisionsUsed: 2 }).remaining).toBe(1);
    const used = revisionAllowance({ bizParams: { onlineOnly: true }, revisionsUsed: 3 });
    expect(used).toMatchObject({ remaining: 0, canReviseFree: false });
    expect(revisionAllowance({}).canReviseFree).toBe(true);
    expect(isRemoteTerms({ bizParams: { onlineOnly: true } })).toBe(true);
  });
});

describe("第3刀 小额高频同对手刷单基础防线（<5 单留痕，不动 ≥5 单闭环口径）", () => {
  const o = (providerId: string, customerId: string, gmvYuan: number, excluded = false) => ({
    providerId, customerId, gmvYuan, excluded,
  });

  it("同对 3~4 单且每单 ≤¥500 → 留痕警告", () => {
    const w = detectSmallRapidPairs([o("p1", "c1", 100), o("p1", "c1", 200), o("p1", "c1", 300)]);
    expect(w).toEqual([
      { providerId: "p1", customerId: "c1", orderCount: 3, totalGmvYuan: 600, avgGmvYuan: 200, reason: "small_rapid_pair" },
    ]);
    expect(detectSmallRapidPairs([o("p1", "c1", 10), o("p1", "c1", 10), o("p1", "c1", 10), o("p1", "c1", 10)])).toHaveLength(1);
  });

  it("2 单不报；5 单归闭环口径不报；含大单不报；已剔除不计", () => {
    expect(detectSmallRapidPairs([o("p1", "c1", 100), o("p1", "c1", 100)])).toEqual([]);
    expect(detectSmallRapidPairs([o("p1", "c1", 100), o("p1", "c1", 100), o("p1", "c1", 100), o("p1", "c1", 100), o("p1", "c1", 100)])).toEqual([]);
    expect(detectSmallRapidPairs([o("p1", "c1", 100), o("p1", "c1", 100), o("p1", "c1", 600)])).toEqual([]);
    expect(detectSmallRapidPairs([o("p1", "c1", 100), o("p1", "c1", 100), o("p1", "c1", 100, true)])).toEqual([]);
  });
});

describe("批21 周键对齐", () => {
  it("2026-12-29（周二）归属周一 2026-12-28", () => {
    expect(weekOfMs(Date.parse("2026-12-29T10:00:00.000Z"))).toBe("2026-12-28");
    expect(weekOfMs(Date.parse("2026-12-28T00:00:00.000Z"))).toBe("2026-12-28");
  });
});
