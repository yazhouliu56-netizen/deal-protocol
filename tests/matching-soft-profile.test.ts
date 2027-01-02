// 双边匹配第1切片 soft-profile 纯核考卷：零样本中性护航、平滑曲线、零证据不打标、隐私防线与软契合算子。
import { describe, it, expect } from "vitest";
import {
  deriveProviderSoftProfile,
  extractDemandSoftSignals,
  scoreSoftTraitFit,
} from "../src/base/matching/soft-profile";

const BANNED_WORDS = ["资金" + "池", "奖" + "池", "基" + "金", "抽" + "奖", "返" + "现", "瓜分" + "现金", "护" + "工", "医疗" + "护理"];

describe("deriveProviderSoftProfile 响应可靠度平滑", () => {
  it("零样本新入驻保持中性 0.750 且不打任何标签", () => {
    const r = deriveProviderSoftProfile({});
    expect(r.responseReliability).toBe(0.75);
    expect(r.softTags).toEqual([]);
    expect(r.deterministicSummary).toContain("尚在积累");
  });

  it("高拒单样本平滑下探但不跌破钳制下限", () => {
    const r = deriveProviderSoftProfile({ waveStats: { sentCount: 10, matchedCount: 1, declinedCount: 9 } });
    expect(r.responseReliability).toBeGreaterThan(0.2);
    expect(r.responseReliability).toBeLessThan(0.4);
  });

  it("极端全拒样本钳制在 0.200 下限", () => {
    const r = deriveProviderSoftProfile({ waveStats: { sentCount: 20, matchedCount: 0, declinedCount: 20 } });
    expect(r.responseReliability).toBe(0.2);
  });

  it("多单稳健接单可靠度高位", () => {
    const r = deriveProviderSoftProfile({ waveStats: { sentCount: 12, matchedCount: 11, declinedCount: 0 } });
    expect(r.responseReliability).toBeGreaterThan(0.85);
  });

  it("极少样本不误杀：两送两拒仍保留温和中位以上", () => {
    const r = deriveProviderSoftProfile({ waveStats: { sentCount: 2, matchedCount: 0, declinedCount: 2 } });
    expect(r.responseReliability).toBeGreaterThan(0.5);
  });
});

describe("deriveProviderSoftProfile 证据打标", () => {
  it("两条公开评语一致夸耐心温和才打标且分数抬升", () => {
    const r = deriveProviderSoftProfile({
      reviews: [
        { rating: 5, comment: "耐心温和，动作轻" },
        { rating: 5, comment: "很有耐心，脾气好" },
      ],
    });
    expect(r.softTags).toContain("耐心温和");
    expect(r.traitScores.patient_gentle).toBeGreaterThan(0.6);
  });

  it("单条评语证据不足不外溢成标签", () => {
    const r = deriveProviderSoftProfile({ reviews: [{ rating: 5, comment: "耐心温和，动作轻" }] });
    expect(r.softTags).not.toContain("耐心温和");
  });

  it("三维守时分两次高分支撑准时守信标签", () => {
    const r = deriveProviderSoftProfile({
      reviews: [
        { rating: 4, ratingPunctuality: 5, comment: "干得不错" },
        { rating: 4, ratingPunctuality: 5, comment: "挺好的" },
      ],
    });
    expect(r.softTags).toContain("准时守信");
  });

  it("客观履约率强信号可支撑准时标签并抬高分数", () => {
    const r = deriveProviderSoftProfile({ objectiveRate: { rate: 0.95, n: 5 } });
    expect(r.softTags).toContain("准时守信");
    expect(r.traitScores.punctual_reliable).toBeGreaterThan(0.7);
  });

  it("安全简报两次提及细致收尾支撑细节与收尾标签", () => {
    const r = deriveProviderSoftProfile({
      safetySummaries: ["做事细致，收尾利落", "细节用心，打扫干净"],
    });
    expect(r.softTags).toContain("细节用心");
    expect(r.softTags).toContain("收尾利落");
  });

  it("低分无关键词评语零证据不打标", () => {
    const r = deriveProviderSoftProfile({
      reviews: [
        { rating: 1, comment: "一般般" },
        { rating: 2, comment: "不太行" },
      ],
    });
    expect(r.softTags).toEqual([]);
  });

  it("多特质证据齐备时标签上限 6 枚", () => {
    const text = "耐心温和 准时守时 宠物友好 不抽烟无烟 细致安全 收尾利落 回复快 长辈 手机";
    const r = deriveProviderSoftProfile({
      reviews: [
        { rating: 5, comment: text },
        { rating: 5, comment: text },
      ],
    });
    expect(r.softTags.length).toBeLessThanOrEqual(6);
    expect(r.softTags.length).toBeGreaterThan(0);
  });
});

describe("deriveProviderSoftProfile 隐私与合规防线", () => {
  it("公开评语中的手机号与邮箱不穿透到任何输出", () => {
    const r = deriveProviderSoftProfile({
      reviews: [
        { rating: 5, comment: "耐心温和，电话13812345678，邮箱a@b.com" },
        { rating: 5, comment: "耐心温和，联系13812345678" },
      ],
    });
    const serialized = JSON.stringify(r);
    expect(serialized).not.toContain("13812345678");
    expect(serialized).not.toContain("a@b.com");
    expect(serialized).not.toContain("@");
  });

  it("私密反馈字段即使含敏感标记与关键词也绝不进入画像输出", () => {
    const sneaky = { rating: 5, comment: "普通完成" } as Record<string, unknown>;
    sneaky.private_feedback = "MARKERXYZ 耐心温和 准时守信";
    const r = deriveProviderSoftProfile({ reviews: [sneaky as never, { ...sneaky } as never] });
    const serialized = JSON.stringify(r);
    expect(serialized).not.toContain("MARKERXYZ");
    expect(r.softTags).not.toContain("耐心温和");
    expect(r.deterministicSummary).not.toContain("MARKERXYZ");
  });

  it("丰富证据下输出零禁用词", () => {
    const r = deriveProviderSoftProfile({
      reviews: [
        { rating: 5, comment: "耐心温和 准时守信 细致安全" },
        { rating: 5, comment: "耐心周到 细致用心 收尾利落" },
      ],
      safetySummaries: ["做事细致，收尾利落"],
      waveStats: { sentCount: 6, matchedCount: 5, declinedCount: 0 },
    });
    const serialized = JSON.stringify(r);
    for (const word of BANNED_WORDS) expect(serialized).not.toContain(word);
    expect(r.deterministicSummary.length).toBeGreaterThan(0);
    expect(r.deterministicSummary.endsWith("。")).toBe(true);
  });
});

describe("extractDemandSoftSignals 跨品类软需求识别", () => {
  it("识别宠物与无烟期望", () => {
    const s = extractDemandSoftSignals({ description: "家里有猫，不要抽烟" });
    expect(s).toContain("pet_friendly");
    expect(s).toContain("smoke_free");
  });

  it("识别长辈耐心期望（耳背老人动作轻）", () => {
    const s = extractDemandSoftSignals({ title: "耳背老人陪护", homeRules: "动作轻点，耐心些" });
    expect(s).toContain("elder_friendly");
    expect(s).toContain("patient_gentle");
  });

  it("识别守时、教手机与用电安全期望", () => {
    const s = extractDemandSoftSignals({ description: "请守时到达，教长辈用手机，注意用电安全" });
    expect(s).toContain("punctual_reliable");
    expect(s).toContain("tech_helpful");
    expect(s).toContain("safety_conscious");
  });

  it("空输入回空信号不抛错", () => {
    expect(extractDemandSoftSignals({})).toEqual([]);
    expect(extractDemandSoftSignals({ description: null, householdTaboos: ["忌辛辣"] })).toEqual([]);
  });
});

describe("scoreSoftTraitFit 契合分排序与可读原因", () => {
  it("高分画像契合分高于低分画像且原因可读", () => {
    const signals = extractDemandSoftSignals({ description: "家里有猫，不要抽烟" });
    const good = scoreSoftTraitFit(signals, {
      softTags: ["宠物友好", "室内无烟洁净"],
      traitScores: { pet_friendly: 0.9, smoke_free: 0.9 },
    });
    const bad = scoreSoftTraitFit(signals, { traitScores: { pet_friendly: 0.2, smoke_free: 0.2 } });
    expect(good.score).toBeGreaterThanOrEqual(80);
    expect(good.score).toBeGreaterThan(bad.score);
    expect(good.reasons).toContain("符合家庭不抽烟习惯");
    expect(good.reasons).toContain("宠物友好");
  });

  it("无软信号时回中性 50 分且无原因", () => {
    expect(scoreSoftTraitFit([], { traitScores: { pet_friendly: 1 } })).toEqual({ score: 50, reasons: [] });
  });

  it("同输入两次算分确定性一致", () => {
    const signals = ["patient_gentle", "punctual_reliable"];
    const profile = { softTags: ["耐心温和"], traitScores: { patient_gentle: 0.8, punctual_reliable: 0.45 } };
    expect(scoreSoftTraitFit(signals, profile)).toEqual(scoreSoftTraitFit(signals, profile));
  });

  it("标签加成在同分基线上产生可测差异", () => {
    const tagged = scoreSoftTraitFit(["pet_friendly"], { softTags: ["宠物友好"], traitScores: { pet_friendly: 0.5 } });
    const untagged = scoreSoftTraitFit(["pet_friendly"], { traitScores: { pet_friendly: 0.5 } });
    expect(tagged.score).toBe(untagged.score + 8);
  });

  it("派生画像与需求信号端到端契合自洽", () => {
    const derived = deriveProviderSoftProfile({
      reviews: [
        { rating: 5, comment: "耐心温和，和老人沟通耐心" },
        { rating: 5, comment: "很有耐心，善与长辈沟通" },
      ],
    });
    const fit = scoreSoftTraitFit(extractDemandSoftSignals({ description: "独居老人，耳背，需要耐心" }), derived);
    expect(fit.score).toBeGreaterThan(50);
    expect(fit.reasons.length).toBeGreaterThan(0);
  });
});
