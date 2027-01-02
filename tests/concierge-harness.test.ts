/**
 * 管家第 5 切片考卷：工具白名单与写操作拦截、游客隔离、双轨路由器、
 * 记忆蒸馏 PII 擦洗、长对话折叠窗口、零禁用词/零象形符号。全部纯逻辑。
 */
import { describe, expect, it } from "vitest";
import {
  buildCompactionWindow,
  CONCIERGE_READ_TOOLS,
  extractDistilledMemoryCandidates,
  isReadToolName,
  matchToolsFastTrack,
  parseToolPlanJson,
  shouldPlanTools,
  validateToolPlan,
  type HarnessMessage,
} from "@/base/concierge/harness";

const BANNED = /资金池|奖池|基金|抽奖|返现|瓜分现金|护工|医疗护理/;
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
const UUID_LIKE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

describe("CONCIERGE_READ_TOOLS 白名单", () => {
  it("恰 5 个只读工具且全部通过 isReadToolName", () => {
    expect(CONCIERGE_READ_TOOLS).toHaveLength(5);
    for (const t of CONCIERGE_READ_TOOLS) expect(isReadToolName(t)).toBe(true);
  });

  it("写操作与未知工具一律被拒", () => {
    const plan = validateToolPlan(
      ["create_demand", "delete_memory", "publish_now", "pay_contract", "lookup_active_orders", "unknown_tool"],
      false,
    );
    expect(plan.map((p) => p.tool)).toEqual(["lookup_active_orders"]);
  });

  it("每轮至多 3 个工具且去重", () => {
    const plan = validateToolPlan(
      ["lookup_active_orders", "lookup_active_orders", "lookup_settled_history", "check_fixed_providers_status", "estimate_category_market", "inspect_household_profile"],
      false,
    );
    expect(plan).toHaveLength(3);
    expect(new Set(plan.map((p) => p.tool)).size).toBe(3);
  });
});

describe("游客隔离", () => {
  it("游客计划只保留行情工具", () => {
    const plan = validateToolPlan(
      ["lookup_active_orders", "check_fixed_providers_status", "estimate_category_market", "inspect_household_profile"],
      true,
    );
    expect(plan.map((p) => p.tool)).toEqual(["estimate_category_market"]);
  });

  it("规划 JSON 解析对游客同样强制隔离", () => {
    const raw = '先看看 {"tools":[{"tool":"lookup_settled_history"},{"tool":"estimate_category_market"}]} 好的';
    expect(parseToolPlanJson(raw, true).map((p) => p.tool)).toEqual(["estimate_category_market"]);
    expect(parseToolPlanJson(raw, false).map((p) => p.tool)).toEqual(["lookup_settled_history", "estimate_category_market"]);
  });

  it("坏 JSON 与非字符串输入回空计划", () => {
    expect(parseToolPlanJson("没有工具", false)).toEqual([]);
    expect(parseToolPlanJson("{坏掉", false)).toEqual([]);
    expect(parseToolPlanJson(null as unknown as string, false)).toEqual([]);
  });
});

describe("双轨路由器", () => {
  it("快轨：固定熟人在线", () => {
    expect(matchToolsFastTrack("帮我查下固定熟人阿姨在线吗").map((t) => t.tool)).toContain("check_fixed_providers_status");
  });

  it("快轨：订单进展与报价", () => {
    expect(matchToolsFastTrack("我的订单进展到哪了，报价怎么样").map((t) => t.tool)).toContain("lookup_active_orders");
  });

  it("快轨：上次花销与简报", () => {
    expect(matchToolsFastTrack("上次保洁花了多少钱，简报说了什么").map((t) => t.tool)).toContain("lookup_settled_history");
  });

  it("快轨：行情与附近供给", () => {
    expect(matchToolsFastTrack("居家保洁大概多少钱，附近有没有师傅").map((t) => t.tool)).toContain("estimate_category_market");
  });

  it("快轨：家庭档案与长期委托", () => {
    expect(matchToolsFastTrack("你记得我家什么习惯，有哪些长期委托").map((t) => t.tool)).toContain("inspect_household_profile");
  });

  it("闲聊不命中快轨也不触发规划；查询类问句触发规划", () => {
    expect(matchToolsFastTrack("今天天气怎么样")).toEqual([]);
    expect(shouldPlanTools("今天天气怎么样")).toBe(false);
    expect(shouldPlanTools("帮我查一下靠谱的保洁推荐")).toBe(true);
  });
});

describe("extractDistilledMemoryCandidates", () => {
  const user = (content: string): HarnessMessage => ({ role: "user", content });

  it("周末上午偏好与避开午休被提炼", () => {
    const out = extractDistilledMemoryCandidates(
      [user("我一般喜欢周末上午约，尽量避开下午两点午休")],
      [],
      "2027-02-01T09:00:00.000Z",
    );
    const summaries = out.map((o) => o.summary).join("；");
    expect(summaries).toContain("周末");
    expect(summaries).toContain("午休");
    expect(out.every((o) => o.updatedAt === "2027-02-01T09:00:00.000Z")).toBe(true);
  });

  it("预算习惯与忌推销被提炼", () => {
    const out = extractDistilledMemoryCandidates([user("预算300元左右，不要推销")], []);
    const summaries = out.map((o) => o.summary).join("；");
    expect(summaries).toContain("300");
    expect(summaries).toContain("推销");
  });

  it("PII 擦洗：手机号/门牌/身份证零残余", () => {
    const out = extractDistilledMemoryCandidates(
      [user("电话13812345678，住在3号楼2单元501室，证件110101199001011234，预算300元左右")],
      [],
    );
    const text = JSON.stringify(out);
    expect(text).not.toContain("13812345678");
    expect(text).not.toMatch(/1[3-9]\d{9}/);
    expect(text).not.toContain("501");
    expect(text).not.toContain("110101199001011234");
  });

  it("只提炼 user 输入、去重既有条目、总量上限 20", () => {
    const existing = [{
      id: "distilled-x", key: "avoid_lunch_rest", category: "时间偏好",
      summary: "尽量避开午休时段上门", source: "对话提炼", updatedAt: "2027-01-01T00:00:00.000Z",
    }];
    const out = extractDistilledMemoryCandidates(
      [
        { role: "assistant", content: "尽量避开午休" },
        user("尽量避开中午午休"),
        user("尽快避开午休时段"),
      ],
      existing,
    );
    expect(out.map((o) => o.summary)).not.toContain("尽量避开午休时段上门");

    const many = Array.from({ length: 19 }, (_, i) => ({
      id: `d-${i}`, key: `k${i}`, category: "时间偏好", summary: `既有备忘 ${i}`, source: "手动添加", updatedAt: "",
    }));
    const capped = extractDistilledMemoryCandidates(
      [user("喜欢上午办理，预算200元左右，不要推销，家里有只猫")],
      many,
    );
    expect(many.length + capped.length).toBeLessThanOrEqual(20);
  });

  it("蒸馏输出零禁用词、零象形符号、零 UUID 形态串", () => {
    const out = extractDistilledMemoryCandidates([user("偏好周六上午，预算三百元左右，家里养了只猫，不要推销")], []);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(BANNED);
    expect(text).not.toMatch(EMOJI);
    expect(text).not.toMatch(UUID_LIKE);
  });
});

describe("buildCompactionWindow", () => {
  const msgs = (n: number): HarnessMessage[] =>
    Array.from({ length: n }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: i === 2 ? "我喜欢周末上午约，预算300元左右" : i === 5 ? "合同已发起委托，等待接单" : `第${i}条对话内容`,
      createdAt: `2027-01-01T10:${String(i).padStart(2, "0")}:00`,
    }));

  it("30 条以内不折叠", () => {
    const r = buildCompactionWindow(msgs(30), null);
    expect(r.compacted).toBe(false);
    expect(r.messages).toHaveLength(30);
    expect(r.foldedCount).toBe(0);
  });

  it("超过 30 条折叠更早历史、保留最近 24 条并生成结构化摘要", () => {
    const r = buildCompactionWindow(msgs(40), null);
    expect(r.compacted).toBe(true);
    expect(r.foldedCount).toBe(16);
    expect(r.messages).toHaveLength(24);
    expect(r.messages[0]?.content).toContain("第16条");
    expect(r.summary).toContain("偏好");
    expect(r.summary).toContain("300");
    expect(r.compactedUntilAt).toBe("2027-01-01T10:15:00");
  });

  it("折叠摘要拼接既有摘要，输出零禁用词与 PII", () => {
    const list = [...msgs(35), { role: "user" as const, content: "电话13812345678 预算200元左右", createdAt: "2027-01-02T09:00:00" }];
    const r = buildCompactionWindow(list, "先前摘要一行");
    expect(r.summary).toContain("先前摘要一行");
    expect(r.summary).not.toContain("13812345678");
    expect(JSON.stringify(r)).not.toMatch(BANNED);
    expect(JSON.stringify(r)).not.toMatch(EMOJI);
  });
});
