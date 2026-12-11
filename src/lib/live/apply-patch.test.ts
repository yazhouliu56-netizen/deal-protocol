/** Live patch 合并考卷：增量字段精准合并、对比照要求进验收、预览重建、原状态不被改写。 */
import { describe, it, expect } from "vitest";
import { emptyDraft } from "@/base/order/publish-draft";
import { applyLivePatchToCabinState, toInterpretResult, type CabinLiveState } from "./apply-patch";

const base: CabinLiveState = {
  draft: emptyDraft(),
  domainProfile: null,
  guidedFields: [],
  stages: [],
  photoFacts: [],
  liveProtocolPreview: null,
};

describe("applyLivePatchToCabinState", () => {
  it("类目/预算/时间增量合并且不改入参", () => {
    const next = applyLivePatchToCabinState(base, {
      category: "同城跑腿",
      budgetYuan: 40,
      time: "明天下午三点前",
      needsComparisonPhoto: true,
    });
    expect(next.draft.category).toBe("同城跑腿");
    expect(next.draft.budgetYuan).toBe(40);
    expect(next.draft.time).toBe("明天下午三点前");
    expect(base.draft.category).toBe("");
    expect(next.domainProfile?.scene).toBe("同城跑腿");
    expect(next.liveProtocolPreview?.acceptanceRules.some((r) => r.includes("对比照片"))).toBe(true);
    const asResult = toInterpretResult(next);
    expect(asResult.missing).toEqual(["area"]);
    expect(asResult.source).toBe("llm");
  });

  it("交付/禁忌进 note 与权责，分期替换", () => {
    const s1 = applyLivePatchToCabinState(base, {
      category: "装修维修",
      deliveryNotes: "隐蔽工程封板前验收",
      specialNotes: "高压电工须持证",
      suggestedStages: [{ title: "隐蔽验收", weightPct: 100, acceptance: "完工对比照片" }],
    });
    expect(s1.draft.note).toContain("隐蔽工程封板前验收");
    expect(s1.draft.note).toContain("高压电工须持证");
    expect(s1.stages).toHaveLength(1);
    expect(s1.liveProtocolPreview?.responsibilities[0]).toBe("隐蔽工程封板前验收");
  });

  it("空增量保持既有草案（预览仍可构建）", () => {
    const seeded: CabinLiveState = {
      ...base,
      draft: { category: "日常保洁", time: "周六", area: "小区", budgetYuan: 150, note: "" },
    };
    const next = applyLivePatchToCabinState(seeded, {});
    expect(next.draft.category).toBe("日常保洁");
    expect(next.liveProtocolPreview?.title).toContain("智能协议草案");
  });
});
