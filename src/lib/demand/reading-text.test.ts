/** 6 批读单文本考卷：人话摘要齐要素、高风险提示、无内部字段名。 */
import { describe, it, expect } from "vitest";
import { buildDemandReadingText } from "./reading-text";

describe("buildDemandReadingText", () => {
  it("装修单：场景/标签/关注点/预算/高风险提示齐全", () => {
    const t = buildDemandReadingText(
      { title: "厨房水电改造", description: "涉及高压电工", price: 5000, budget: null, timeslot_start: null },
      { scene: "装修维修", tags: ["包工包料确认", "质保尾款"], values: ["包工包料", "涉及高压电工"], photoFacts: [], thumbs: [] },
    );
    expect(t).toContain("厨房水电改造");
    expect(t).toContain("装修维修");
    expect(t).toContain("包工包料确认");
    expect(t).toContain("预算约 5000 元");
    expect(t).toContain("证件齐全再接单");
    expect(t).not.toContain("materials");
    expect(t).not.toContain("domainFocus");
  });

  it("无 focus 的普通单：只报标题与预算，无臆造字段", () => {
    const t = buildDemandReadingText(
      { title: "上门保洁一次", description: null, price: null, budget: 150, timeslot_start: null },
      null,
    );
    expect(t).toContain("上门保洁一次");
    expect(t).toContain("参考报价约 150 元");
    expect(t).not.toContain("证件齐全");
  });
});
