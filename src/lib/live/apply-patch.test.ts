/** Live patch 合并考卷：增量字段精准合并、对比照要求进验收、预览重建、原状态不被改写。 */
import { describe, it, expect } from "vitest";
import { emptyDraft } from "@/base/order/publish-draft";
import {
  applyLivePatchToCabinState,
  mergeManualProtectedResult,
  toInterpretResult,
  type CabinLiveState,
} from "./apply-patch";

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

  it("8A 手改保护：服务端新值不覆盖用户刚改过的字段/引导/分期", () => {
    const merged = mergeManualProtectedResult({
      localDraft: { category: "同城跑腿", time: "下周六上午", area: "幸福家园", budgetYuan: 66, note: "自带工具" },
      localGuided: [
        { key: "itemInfo", question: "物品？", options: ["易碎品"], required: true, value: "易碎品", widget: "chips" },
      ],
      localStages: [{ title: "我的阶段", weightPct: 100, acceptance: "我的凭证" }],
      server: {
        draft: { category: "跑腿服务", time: "今天", area: "别处", budgetYuan: 40, note: "服务端备注" },
        missing: [],
        question: null,
        photoFacts: [],
        source: "llm",
        domainProfile: { scene: "同城跑腿", focusTags: [] },
        guidedFields: [
          { key: "itemInfo", question: "物品？", options: ["易碎品"], required: true, value: "" },
        ],
        suggestedStages: [{ title: "服务端阶段", weightPct: 100, acceptance: "服务端凭证" }],
        liveProtocolPreview: null,
      },
      dirty: new Set(["time", "budgetYuan", "guided:itemInfo", "stages"]),
    });
    expect(merged.draft.time).toBe("下周六上午");
    expect(merged.draft.budgetYuan).toBe(66);
    expect(merged.draft.category).toBe("跑腿服务"); // 未手改字段服从服务端
    expect(merged.guidedFields?.[0].value).toBe("易碎品");
    expect(merged.suggestedStages?.[0].title).toBe("我的阶段");
  });

  it("模块8 手改锁：Live patch 不覆盖手改预算/类目，并产出采纳建议", () => {
    const seeded: CabinLiveState = {
      ...base,
      draft: { category: "日常保洁", time: "周六", area: "小区", budgetYuan: 55, note: "自带工具" },
    };
    const next = applyLivePatchToCabinState(
      seeded,
      { budgetYuan: 999, category: "同城跑腿", time: "明天" },
      { dirty: new Set(["budgetYuan"]) },
    );
    expect(next.draft.budgetYuan).toBe(55);
    expect(next.draft.category).toBe("同城跑腿"); // 未锁字段正常更新
    expect(next.patchSuggestions?.[0]).toMatchObject({ field: "budgetYuan", valueText: "¥999" });
  });

  it("模块8 新字段落位：onlineOnly/quoteMode/exactAddress 与时长进引导槽位", () => {
    const next = applyLivePatchToCabinState(base, {
      onlineOnly: true,
      quoteMode: "B",
      exactAddress: "望京SOHO T2 1508",
      publicArea: "望京商圈",
      durationMinutes: 360,
      guidedPatch: [{ key: "itemInfo", value: "贵重物品" }],
    });
    expect(next.onlineOnly).toBe(true);
    expect(next.quoteMode).toBe("B");
    expect(next.exactAddress).toBe("望京SOHO T2 1508");
    expect(next.draft.area).toBe("望京商圈");
    const dur = next.guidedFields.find((g) => g.key === "duration");
    expect(dur?.value).toContain("360");
    expect(next.guidedFields.find((g) => g.key === "itemInfo")?.value).toBe("贵重物品");
  });

  it("模块8 槽位归一：同槽位 guidedPatch 只留一条（新值更新旧值）", () => {
    const seeded: CabinLiveState = {
      ...base,
      guidedFields: [
        { key: "duration", question: "服务时长？", options: [], required: true, value: "60分钟" },
        { key: "duration2", question: "做多久？", options: [], required: false, value: "30分钟" },
      ],
    };
    const next = applyLivePatchToCabinState(seeded, { durationMinutes: 360 });
    const durFields = next.guidedFields.filter((g) => g.key.startsWith("duration"));
    expect(durFields).toHaveLength(1);
    expect(durFields[0].value).toContain("360");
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
