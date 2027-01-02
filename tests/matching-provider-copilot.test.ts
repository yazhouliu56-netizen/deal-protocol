// 双边匹配第3切片考卷：副驾契合分/强项命中/禁忌提醒/留言草稿确定性与零编造零 PII 防线。
import { describe, it, expect } from "vitest";
import { buildProviderOrderCopilot } from "@/base/matching/provider-copilot";

const BANNED = ["资金" + "池", "奖" + "池", "基" + "金", "抽" + "奖", "返" + "现", "瓜分" + "现金", "护" + "工", "医疗" + "护理"];

const veteran = {
  softTags: ["宠物友好", "耐心温和"],
  traitScores: { pet_friendly: 0.92, patient_gentle: 0.88 },
  responseReliability: 0.92,
  skills: ["宠物清洁", "家电维修"],
  verified: true,
  hasPoliceClearance: true,
};

describe("buildProviderOrderCopilot 契合与强项", () => {
  it("老手命中宠物期望：高度契合且强项/提醒/留言齐备", () => {
    const c = buildProviderOrderCopilot(
      { title: "宠物清洁护理", description: "家里有猫，动作轻一点", category: "宠物清洁", householdTaboos: ["家有宠物"] },
      veteran,
    );
    expect(c.fitLabel).toBe("高度契合");
    expect(c.fitScore).toBeGreaterThanOrEqual(80);
    expect(c.matchedStrengths).toContain("宠物友好");
    expect(c.tabooHighlights.some((l) => l.includes("宠物"))).toBe(true);
    expect(c.suggestedReply).toContain("宠物");
    expect(c.mySoftTags).toEqual(["宠物友好", "耐心温和"]);
    expect(c.myResponseReliability).toBe(0.92);
  });

  it("技能真实重合计入强项（类目命中）", () => {
    const c = buildProviderOrderCopilot(
      { title: "家电维修上门", description: "冰箱不制冷需检修", category: "家电维修" },
      veteran,
    );
    expect(c.matchedStrengths.some((s) => s.includes("家电维修"))).toBe(true);
  });

  it("契合分居中为良好匹配标签", () => {
    const c = buildProviderOrderCopilot(
      { description: "家里有猫" },
      { softTags: ["宠物友好"], traitScores: { pet_friendly: 0.65 } },
    );
    expect(c.fitLabel).toBe("良好匹配");
    expect(c.fitScore).toBeGreaterThanOrEqual(60);
    expect(c.fitScore).toBeLessThan(80);
  });

  it("无信号需求回常规参考且强项不虚报", () => {
    const c = buildProviderOrderCopilot({ title: "普通保洁", description: "日常打扫" }, { ...veteran, softTags: [], traitScores: {} });
    expect(c.fitLabel).toBe("常规参考");
    expect(c.matchedStrengths).toEqual([]);
  });
});

describe("buildProviderOrderCopilot 新手诚实防线", () => {
  it("零画像新手使用温和诚实措辞，绝不编造口碑标签", () => {
    const c = buildProviderOrderCopilot({ title: "收纳整理", description: "家里有猫，请耐心些" }, {});
    expect(c.mySoftTags).toEqual([]);
    expect(c.myResponseReliability).toBe(0.75);
    expect(c.suggestedReply).toContain("新入驻");
    expect(c.suggestedReply).toContain("暂无足够口碑标签");
    expect(c.suggestedReply).not.toContain("耐心温和");
    expect(c.suggestedReply).not.toContain("口碑公认");
    expect(c.matchedStrengths).toEqual([]);
  });

  it("新手有真实技能命中时可如实带出技能但不冒充口碑", () => {
    const c = buildProviderOrderCopilot(
      { title: "家电维修", category: "家电维修", description: "需要检修" },
      { skills: ["家电维修"] },
    );
    expect(c.matchedStrengths.some((s) => s.includes("家电维修"))).toBe(true);
    expect(c.suggestedReply).toContain("家电维修");
    expect(c.suggestedReply).not.toContain("口碑公认");
  });
});

describe("buildProviderOrderCopilot 禁忌提醒与价格提示", () => {
  it("无烟/守时/长辈禁忌逐条转成行前提醒", () => {
    const c = buildProviderOrderCopilot(
      { description: "室内不要抽烟，请守时到达，家里有耳背老人" },
      veteran,
    );
    const joined = c.tabooHighlights.join("；");
    expect(joined).toContain("禁烟");
    expect(joined).toContain("准时到场");
    expect(joined).toContain("长辈");
    expect(c.tabooHighlights.length).toBeLessThanOrEqual(4);
  });

  it("参考区间齐备时给出理性价格提示并标注预算位置", () => {
    const c = buildProviderOrderCopilot(
      { title: "保洁", budgetYuan: 180, priceMinYuan: 150, priceMaxYuan: 260 },
      veteran,
    );
    expect(c.priceTip).toContain("¥150");
    expect(c.priceTip).toContain("¥260");
    expect(c.priceTip).toContain("理性报价");
  });

  it("无区间无预算回落诚实提示", () => {
    const c = buildProviderOrderCopilot({ title: "保洁" }, veteran);
    expect(c.priceTip).toContain("暂无");
    expect(c.priceTip).toContain("合理报价");
  });

  it("仅预算时提示结合预算理性报价", () => {
    const c = buildProviderOrderCopilot({ budgetYuan: 300 }, veteran);
    expect(c.priceTip).toContain("¥300");
  });
});

describe("buildProviderOrderCopilot 隐私与合规防线", () => {
  it("需求原文中的联系方式与门牌信息不回显到任何输出字段", () => {
    const c = buildProviderOrderCopilot(
      { title: "保洁", description: "联系13812345678，幸福家园3号楼802室，家里有猫" },
      veteran,
    );
    const serialized = JSON.stringify(c);
    expect(serialized).not.toContain("13812345678");
    expect(serialized).not.toContain("802");
    expect(serialized).not.toContain("3号楼");
  });

  it("留言草稿不超过 350 字且零禁用词、零象形符号", () => {
    const c = buildProviderOrderCopilot(
      { title: "综合服务", description: "家里有猫，不要抽烟，耳背老人，动作轻点，请守时，注意安全用电，收尾干净" },
      veteran,
    );
    expect(c.suggestedReply.length).toBeLessThanOrEqual(350);
    const serialized = JSON.stringify(c);
    for (const w of BANNED) expect(serialized).not.toContain(w);
    expect(/\p{Extended_Pictographic}/u.test(serialized)).toBe(false);
  });

  it("确定性：同输入两次输出完全一致", () => {
    const input = { title: "宠物清洁", description: "家里有猫" };
    expect(buildProviderOrderCopilot(input, veteran)).toEqual(buildProviderOrderCopilot(input, veteran));
  });

  it("可靠度缺省中性 0.75、极端值钳制在 0–1", () => {
    expect(buildProviderOrderCopilot({}, {}).myResponseReliability).toBe(0.75);
    expect(buildProviderOrderCopilot({}, { responseReliability: 1.5 }).myResponseReliability).toBe(1);
    expect(buildProviderOrderCopilot({}, { responseReliability: -0.5 }).myResponseReliability).toBe(0);
  });
});
