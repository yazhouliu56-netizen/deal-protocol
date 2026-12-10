/** 5B 行业侧重点摘要考卷：只出人话（场景/标签/已选值），内部 key 不上屏。 */
import { describe, it, expect } from "vitest";
import { extractDomainFocus } from "./domain-focus";

describe("extractDomainFocus", () => {
  it("完整 bizParams.domainFocus → 摘要三件套（不含原始 key）", () => {
    const out = extractDomainFocus({
      bizParams: {
        domainFocus: {
          scene: "装修维修",
          focusTags: ["包工包料确认", "质保尾款"],
          guided: { materials: "包工包料", highRiskWork: "涉及高压电工", warranty: "" },
        },
      },
    });
    expect(out?.scene).toBe("装修维修");
    expect(out?.tags).toEqual(["包工包料确认", "质保尾款"]);
    expect(out?.values).toEqual(["包工包料", "涉及高压电工"]);
    expect(JSON.stringify(out)).not.toContain("materials");
    expect(JSON.stringify(out)).not.toContain("highRiskWork");
  });

  it("无 domainFocus / 空形状 → null", () => {
    expect(extractDomainFocus(null)).toBeNull();
    expect(extractDomainFocus({})).toBeNull();
    expect(extractDomainFocus({ bizParams: {} })).toBeNull();
    expect(extractDomainFocus("nope")).toBeNull();
  });
});
