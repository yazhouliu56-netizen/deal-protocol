// 双边匹配第2切片考卷：四档硬序绝不颠倒、同档三因子重排、新手中性公平、反先发偏差轻提示与 tiebreak。
import { describe, it, expect } from "vitest";
import {
  computeHybridWaveOrder,
  evaluateFirstProposalBias,
  type HybridWaveCandidateInput,
} from "@/base/matching/hybrid-rerank";
import { rankCandidates, type RankCandidateInput } from "@/base/concierge/candidate-ranker";

const BANNED = ["资金" + "池", "奖" + "池", "基" + "金", "抽" + "奖", "返" + "现", "瓜分" + "现金", "护" + "工", "医疗" + "护理"];

const cand = (over: Partial<HybridWaveCandidateInput> & { providerId: string }): HybridWaveCandidateInput => ({
  tier: 0,
  distanceM: 1000,
  ...over,
});

const perfectProfile = {
  softTags: ["宠物友好", "室内无烟洁净", "耐心温和"],
  traitScores: { pet_friendly: 1, smoke_free: 1, patient_gentle: 1 },
};
const awfulProfile = { softTags: [] as string[], traitScores: { pet_friendly: 0, smoke_free: 0, patient_gentle: 0 } };
const SIGNALS3 = ["pet_friendly", "smoke_free", "patient_gentle"];

describe("computeHybridWaveOrder 四档硬序", () => {
  it("家庭固定档绝不被普通档完美软分颠倒", () => {
    const out = computeHybridWaveOrder(
      [
        cand({ providerId: "normal-perfect", tier: 0, softProfile: perfectProfile, responseReliability: 1 }),
        cand({ providerId: "fixed-weak", tier: 3, softProfile: awfulProfile, responseReliability: 0.2 }),
      ],
      SIGNALS3,
    );
    expect(out.map((c) => c.providerId)).toEqual(["fixed-weak", "normal-perfect"]);
  });

  it("四档全序保持：固定 > 收藏 > 同性别 > 普通（即便软分反向）", () => {
    const out = computeHybridWaveOrder(
      [
        cand({ providerId: "n", tier: 0, softProfile: perfectProfile, responseReliability: 1 }),
        cand({ providerId: "g", tier: 1, softProfile: perfectProfile, responseReliability: 1 }),
        cand({ providerId: "f2", tier: 2, softProfile: awfulProfile, responseReliability: 0.2 }),
        cand({ providerId: "f3", tier: 3, softProfile: awfulProfile, responseReliability: 0.2 }),
      ],
      SIGNALS3,
    );
    expect(out.map((c) => c.providerId)).toEqual(["f3", "f2", "g", "n"]);
  });
});

describe("computeHybridWaveOrder 同档软契合与可靠度重排", () => {
  it("同档内后位高契合候选可反超首位低契合候选", () => {
    const out = computeHybridWaveOrder(
      [
        cand({ providerId: "first-bad", softProfile: awfulProfile, responseReliability: 0.2 }),
        cand({ providerId: "second-good", softProfile: perfectProfile, responseReliability: 1 }),
        cand({ providerId: "third-mid", softProfile: null, responseReliability: null }),
      ],
      SIGNALS3,
    );
    expect(out[0]?.providerId).toBe("second-good");
    expect(out[0]?.softFitReasons).toContain("宠物友好");
    expect(out[0]?.hybridScore).toBeGreaterThan(out[1]?.hybridScore ?? 0);
  });

  it("零画像新手中性公平：契合 50、可靠度 75 且保持原静态序不跌档", () => {
    const out = computeHybridWaveOrder(
      [cand({ providerId: "new1" }), cand({ providerId: "new2" }), cand({ providerId: "new3" })],
      SIGNALS3,
    );
    expect(out.map((c) => c.providerId)).toEqual(["new1", "new2", "new3"]);
    for (const c of out) {
      expect(c.softFitScore).toBe(50);
      expect(c.reliabilityPct).toBe(75);
    }
  });

  it("同分时距离更近者优先（显式同归一化值隔离位置分）", () => {
    const out = computeHybridWaveOrder(
      [
        cand({ providerId: "aaa-far", distanceM: 5000, originalRankNorm: 0.5 }),
        cand({ providerId: "zzz-near", distanceM: 500, originalRankNorm: 0.5 }),
      ],
      [],
    );
    expect(out.map((c) => c.providerId)).toEqual(["zzz-near", "aaa-far"]);
  });

  it("同分同距时按 providerId 字典序确定性收尾", () => {
    const out = computeHybridWaveOrder(
      [
        cand({ providerId: "p-b", distanceM: 1000, originalRankNorm: 0.5 }),
        cand({ providerId: "p-a", distanceM: 1000, originalRankNorm: 0.5 }),
      ],
      [],
    );
    expect(out.map((c) => c.providerId)).toEqual(["p-a", "p-b"]);
  });

  it("输出零禁用词且每条附 hybridScore 与 softFitReasons", () => {
    const out = computeHybridWaveOrder(
      [cand({ providerId: "x1", softProfile: perfectProfile, responseReliability: 0.99 })],
      SIGNALS3,
    );
    const serialized = JSON.stringify(out);
    for (const w of BANNED) expect(serialized).not.toContain(w);
    expect(typeof out[0]?.hybridScore).toBe("number");
    expect(Array.isArray(out[0]?.softFitReasons)).toBe(true);
  });
});

describe("evaluateFirstProposalBias 反先发偏差轻提示", () => {
  const base = { demandAgeMinutes: 5, quoteCount: 1, isFixedProvider: false, softFitScore: 40 };

  it("新需求 + 仅首份报价 + 非固定 + 低契合 → 温和提示", () => {
    const r = evaluateFirstProposalBias(base);
    expect(r.shouldShowWaitHint).toBe(true);
    expect(r.reasonText).toBe("刚收到首份报价，如不着急也可稍候几分钟，小肥肥会继续为您对比更契合的服务者。");
  });

  it("需求已逾 15 分钟不提示", () => {
    expect(evaluateFirstProposalBias({ ...base, demandAgeMinutes: 20 }).shouldShowWaitHint).toBe(false);
  });

  it("报价不止一份不提示", () => {
    expect(evaluateFirstProposalBias({ ...base, quoteCount: 3 }).shouldShowWaitHint).toBe(false);
  });

  it("首位为固定熟人或软契合达标不提示", () => {
    expect(evaluateFirstProposalBias({ ...base, isFixedProvider: true }).shouldShowWaitHint).toBe(false);
    expect(evaluateFirstProposalBias({ ...base, softFitScore: 85 }).shouldShowWaitHint).toBe(false);
  });

  it("年龄未知不臆测提示", () => {
    expect(evaluateFirstProposalBias({ ...base, demandAgeMinutes: null }).shouldShowWaitHint).toBe(false);
  });
});

describe("rankCandidates 软契合与先发偏差（管家排序升级）", () => {
  const rc = (over: Partial<RankCandidateInput>): RankCandidateInput => ({
    quoteId: "q1", providerId: "p1", displayName: "王师傅", quoteAmount: 200,
    verified: true, hasPoliceClearance: true, verifiedGender: null, creditScore: 80,
    isFixedProvider: false, householdServiceCount: 0, ...over,
  });

  it("软信号命中高契合候选反超同基础分候选并透出原因与标签", () => {
    const plain = rc({ quoteId: "plain", providerId: "pp" });
    const soft = rc({
      quoteId: "soft", providerId: "ps",
      softTags: ["宠物友好", "室内无烟洁净"],
      traitScores: { pet_friendly: 1, smoke_free: 1 },
      responseReliability: 0.9,
    });
    const r = rankCandidates([plain, soft], {
      budgetCapYuan: 300,
      demandSoftSignals: ["pet_friendly", "smoke_free"],
      demandAgeMinutes: 60,
    });
    expect(r.recommended?.quoteId).toBe("soft");
    expect(r.recommended?.reasons).toContain("宠物友好");
    expect(r.recommended?.reasons).toContain("响应可靠积极");
    expect(r.recommended?.softTags).toEqual(["宠物友好", "室内无烟洁净"]);
    expect(r.waitHint).toBeNull();
  });

  it("单报价新需求且首位非固定低契合时透出 waitHint", () => {
    const only = rc({ quoteId: "only", traitScores: { pet_friendly: 0.1 } });
    const r = rankCandidates([only], {
      budgetCapYuan: 300,
      demandSoftSignals: ["pet_friendly"],
      demandAgeMinutes: 3,
    });
    expect(r.waitHint).toContain("刚收到首份报价");
  });

  it("同条件先提交者不因数组靠前获额外加分（tiebreak 确定性）", () => {
    const a = rc({ quoteId: "q-a", providerId: "pa" });
    const b = rc({ quoteId: "q-b", providerId: "pb" });
    const ctx = { budgetCapYuan: 300, demandAgeMinutes: 60 };
    expect(rankCandidates([a, b], ctx).ranked.map((x) => x.quoteId)).toEqual(
      rankCandidates([b, a], ctx).ranked.map((x) => x.quoteId),
    );
  });
});
