/**
 * 3A Task3：开放式通用分类考卷——自由类目不再被强行塞回 5 类/「家政」，
 * 标准类目关键词归一、未知类目原样透传、LLM 垃圾输出规则兜底。
 */
import { describe, it, expect, vi } from "vitest";

const holder = vi.hoisted(() => ({ ret: "" }));
vi.mock("@/lib/llm", () => ({
  callLLM: async () => holder.ret,
}));

import { classifyDemand, resolveDbCategory } from "./classifier";

describe("resolveDbCategory 开放归一", () => {
  it("标准类目直通", () => {
    expect(resolveDbCategory("家政")).toBe("家政");
    expect(resolveDbCategory("医疗陪护")).toBe("医疗陪护");
  });

  it("关键词落位到标准类目", () => {
    expect(resolveDbCategory("空调维修")).toBe("家政");
    expect(resolveDbCategory("深度保洁")).toBe("家政");
    expect(resolveDbCategory("陪玩社交")).toBe("交友");
    expect(resolveDbCategory("按摩推拿")).toBe("按摩");
  });

  it("未知新类目原样透传（不再强塞家政）", () => {
    expect(resolveDbCategory("上门美甲")).toBe("上门美甲");
    expect(resolveDbCategory("宠物美容")).toBe("宠物美容");
    expect(resolveDbCategory("")).toBe("其他");
  });
});

describe("classifyDemand 开放类目", () => {
  it("LLM 返回新类目 → category/dbCategory 透传新类目", async () => {
    holder.ret = JSON.stringify({
      title: "上门美甲",
      category: "上门美甲",
      description: "周六上门做美甲",
      budgetMin: 150,
      budgetMax: null,
      urgency: "medium",
      address: null,
    });
    const info = await classifyDemand("周六上门做美甲，预算150");
    expect(info.category).toBe("上门美甲");
    expect(info.dbCategory).toBe("上门美甲");
    expect(info.budgetMin).toBe(150);
  });

  it("LLM 返回维修类 → dbCategory 归一为家政", async () => {
    holder.ret = JSON.stringify({
      title: "空调维修",
      category: "家电维修",
      description: "空调不制冷",
      budgetMin: null,
      budgetMax: null,
      urgency: "high",
      address: "三里屯",
    });
    const info = await classifyDemand("空调不制冷了");
    expect(info.dbCategory).toBe("家政");
  });

  it("LLM 返回历史别名类目 → category 经 Canonical 真源归一", async () => {
    holder.ret = JSON.stringify({
      title: "海报设计",
      category: "平面设计",
      description: "帮我设计一张活动海报",
      budgetMin: null,
      budgetMax: null,
      urgency: "medium",
      address: null,
    });
    const info = await classifyDemand("帮我设计一张活动海报");
    expect(info.category).toBe("设计服务");
  });

  it("LLM 输出垃圾 → 兜底其他类目不抛错", async () => {
    holder.ret = "not json at all";
    const info = await classifyDemand("帮我看看");
    expect(info.category).toBe("其他");
    expect(info.dbCategory).toBe("其他");
  });
});
