import { describe, expect, it, vi } from "vitest";

const completeTextMock = vi.hoisted(() => vi.fn(async () => ({ content: "{}" })));
vi.mock("@/adapters/ai/gateway/engine", () => ({ completeText: completeTextMock }));

import { generateProviderSop, getOrCreateProviderSop, sanitizeSopGuide, templateSopForCategory } from "./sop-guide";

describe("批19B SOP 模板兜底与清洗", () => {
  it("家电维修模板含工具/SOP/防背锅三段", () => {
    const g = templateSopForCategory("家电维修");
    expect(g.source).toBe("template");
    expect(g.tools.join(" ")).toContain("万用表");
    expect(g.steps.length).toBeGreaterThanOrEqual(3);
    expect(g.tips.join(" ")).toContain("角阀");
  });

  it("sanitize 截断超长与去重；全空回 null", () => {
    expect(sanitizeSopGuide({ tools: ["  螺丝刀  ", "螺丝刀", 123], steps: [], tips: [] })?.tools).toEqual(["螺丝刀"]);
    expect(sanitizeSopGuide({ tools: [], steps: [], tips: [] })).toBeNull();
    expect(sanitizeSopGuide("junk")).toBeNull();
  });

  it("AI 生成失败回落模板（不抛）", async () => {
    completeTextMock.mockRejectedValueOnce(new Error("gateway down"));
    const g = await generateProviderSop("家电维修", "空调不制冷");
    expect(g.source).toBe("template");
    expect(g.tools.length).toBeGreaterThan(0);
  });
});

describe("批19B SOP 缓存（不重复调模型）", () => {
  it("terms 已有 providerSopGuide → 直接返回缓存且零模型调用", async () => {
    completeTextMock.mockClear();
    const preset = { tools: ["万用表"], steps: ["先拍现状"], tips: ["角阀先告知"], source: "template" };
    const svc = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { id: "c1", terms: JSON.stringify({ category: "家电维修", title: "空调维修", providerSopGuide: preset }) },
              error: null,
            }),
          }),
        }),
        update: () => ({ eq: async () => ({ error: null }) }),
      }),
    } as never;
    const res = await getOrCreateProviderSop(svc, "c1");
    expect(res?.cached).toBe(true);
    expect(res?.guide.tools).toEqual(["万用表"]);
    expect(completeTextMock).not.toHaveBeenCalled();
  });
});
