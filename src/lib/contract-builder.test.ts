/**
 * 3B Task2 双保险考卷：LLM 成功走主引擎；网关失败走结构化兜底且条款完整。
 */
import { describe, it, expect, vi } from "vitest";

const holder = vi.hoisted(() => ({
  current: { ok: false, content: "", detail: "mock-no-provider" } as {
    ok: boolean; content: string; detail?: string; provider?: string;
  },
  lastMessages: undefined as unknown,
}));
vi.mock("@/adapters/ai/gateway/engine", () => ({
  completeText: async (opts: { messages?: unknown }) => {
    holder.lastMessages = opts?.messages;
    return holder.current;
  },
}));
vi.mock("@/modules/m11-evidence-log/evidence-chain", () => ({
  appendEvidence: async () => null,
}));

import { buildContractMarkdownFromTerms, generateSmartAgreement, deriveProtocolDefId, validateContractMarkdownNumbers, type SmartTerms } from "./contract-builder";

const BASE_INPUT = {
  demandTitle: "厨房深度保洁",
  description: "厨房油烟机和灶台深度清洁",
  category: "家政保洁",
  bizParams: { rooms: 3 },
  startsAt: "2026-12-20T09:00:00.000Z",
  amountYuan: 200,
  stages: [
    { title: "上门清洁", weightPct: 40, acceptance: "油烟机洗净" },
    { title: "完工交付", weightPct: 60, acceptance: "拍照验收" },
  ],
  ammoId: "housekeeping-v1",
  customerName: "李女士",
  providerName: "阿强师傅",
};

describe("generateSmartAgreement 双保险", () => {
  it("deriveProtocolDefId：官方三弹直映射 + 动态约定 + 类目回落", () => {
    expect(deriveProtocolDefId("housekeeping-v1")).toBe("protocol_housekeeping");
    expect(deriveProtocolDefId("meetup-social-v1")).toBe("protocol_meetup");
    expect(deriveProtocolDefId("companion-v1")).toBe("protocol_dating");
    expect(deriveProtocolDefId("car-wash-v1")).toBe("protocol_car-wash-v1");
    expect(deriveProtocolDefId(null, "家政保洁")).toBe("protocol_housekeeping");
  });

  it("LLM 成功：source=llm，正文含 LLM 文本，条款金额守恒", async () => {
    holder.current = {
      ok: true,
      provider: "gemini",
      content: JSON.stringify({
        markdown: "# 智能协议\n\n本合同金额 ¥200 元，厨房深度保洁全流程服务，油烟机与灶台焕然一新，验收标准以拍照留证为准，客户确认后进入结算。\n".repeat(4),
        deliveryStandards: ["油烟机洗净无残留", "灶台焕新"],
      }),
    };
    const r = await generateSmartAgreement(BASE_INPUT);
    const promptText = JSON.stringify(holder.lastMessages ?? "");
    expect(promptText).not.toContain("李女士");
    expect(promptText).not.toContain("阿强师傅");
    expect(promptText).toContain("甲方");
    expect(promptText).toContain("乙方");
    expect(r.source).toBe("llm");
    expect(r.markdown).toContain("厨房深度保洁全流程");
    expect(r.terms.generatedBy).toBe("llm");
    expect(r.terms.stages[0].amountYuan + r.terms.stages[1].amountYuan).toBe(200);
    expect(r.terms.deliveryStandards).toContain("灶台焕新");
    expect(r.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("数字围栏纯函数：千分位金额、标注金额篡改、质保缺失/幻觉", () => {
    expect(validateContractMarkdownNumbers("合同金额 ¥1,200.00，服务内容详见附件说明部分。", { amountYuan: 1200, warrantyDays: 0 })).toBe(true);
    expect(validateContractMarkdownNumbers("订单金额为 999 元，其余条款照此执行并按约结算。", { amountYuan: 200, warrantyDays: 0 })).toBe(false);
    expect(validateContractMarkdownNumbers("本合同金额 200 元，质保期 30 天。", { amountYuan: 200, warrantyDays: 0 })).toBe(false);
    expect(validateContractMarkdownNumbers("本合同金额 200 元，质保期 30 天。", { amountYuan: 200, warrantyDays: 30 })).toBe(true);
    expect(validateContractMarkdownNumbers("本合同金额 200 元，服务内容详见附件说明。", { amountYuan: 200, warrantyDays: 30 })).toBe(false);
    expect(validateContractMarkdownNumbers("完全没有金额的正文 ".repeat(10), { amountYuan: 200, warrantyDays: 0 })).toBe(false);
  });

  it("LLM 标注金额篡改（¥999）→ 回落结构化模板不采用正文", async () => {
    holder.current = {
      ok: true,
      provider: "gemini",
      content: JSON.stringify({
        markdown: `# 智能协议\n\n本合同金额 ¥999 元，厨房深度保洁全流程服务，油烟机与灶台焕然一新，验收标准以拍照留证为准，客户确认后进入结算，按 ¥200 的阶段安排执行。\n`.repeat(4),
        deliveryStandards: ["油烟机洗净无残留"],
      }),
    };
    const r = await generateSmartAgreement(BASE_INPUT);
    expect(r.source).toBe("structured-fallback");
    expect(r.terms.generatedBy).toBe("structured-fallback");
  });

  it("LLM 正文缺订单金额或虚构质保天数 → 回落结构化模板", async () => {
    holder.current = {
      ok: true,
      provider: "gemini",
      content: JSON.stringify({
        markdown: "# 智能协议\n\n厨房深度保洁全流程服务，油烟机与灶台焕然一新，验收标准以拍照留证为准，客户确认后进入结算。\n".repeat(4),
        deliveryStandards: ["油烟机洗净无残留"],
      }),
    };
    const missing = await generateSmartAgreement(BASE_INPUT);
    expect(missing.source).toBe("structured-fallback");

    holder.current = {
      ok: true,
      provider: "gemini",
      content: JSON.stringify({
        markdown: "# 智能协议\n\n本合同金额 ¥200 元，质保期 30 天。厨房深度保洁全流程服务，油烟机与灶台焕然一新，验收标准以拍照留证为准，客户确认后进入结算。\n".repeat(4),
        deliveryStandards: ["油烟机洗净无残留"],
      }),
    };
    const invented = await generateSmartAgreement(BASE_INPUT);
    expect(invented.source).toBe("structured-fallback");
  });

  it("LLM 全灭：结构化兜底完整产出（退款/证据/分期齐全）", async () => {
    holder.current = { ok: false, content: "", detail: "no providers" };
    const r = await generateSmartAgreement(BASE_INPUT);
    expect(r.source).toBe("structured-fallback");
    expect(r.markdown).toContain("智能协议");
    expect(r.markdown).toContain("厨房深度保洁");
    expect(r.terms.refundRules.length).toBeGreaterThanOrEqual(7);
    expect(r.terms.evidence.some((e) => e.type === "before_photo")).toBe(true);
    expect(r.terms.commission.platform).toBeGreaterThan(0);
    expect(r.terms.stages).toHaveLength(2);
  });

  it("第2A刀：线下单注入服务边界与禁垫资条款，家庭禁忌与居家约定脱敏入文且数字围栏通过", async () => {
    holder.current = { ok: false, content: "", detail: "no providers" };
    const r = await generateSmartAgreement({
      ...BASE_INPUT,
      bizParams: {
        householdTaboos: ["忌油漆味，电话13800138000"],
        domainFocus: { guided: [{ key: "home_rules", value: "优先同性别服务者；家中有宠物" }] },
      },
    });
    expect(r.markdown).toContain("严禁服务方私自垫付药费、买菜或购物等任何款项");
    expect(r.markdown).toContain("不含洗浴、扶抱、如厕");
    expect(r.markdown).toContain("不含高空爬梯及超重搬运");
    expect(r.markdown).toContain("家庭共享禁忌");
    expect(r.markdown).toContain("忌油漆味");
    expect(r.markdown).toContain("优先同性别服务者");
    expect(r.markdown).not.toContain("13800138000");
    expect(validateContractMarkdownNumbers(r.markdown, { amountYuan: 200, warrantyDays: 0 })).toBe(true);
  });

  it("第2A刀：纯线上单不注入线下服务边界条款；重生成路径同样带条款", () => {
    const baseTerms: SmartTerms = {
      title: "保洁服务", category: "家政保洁", amountYuan: 200, startsAt: null,
      bizParams: { householdTaboos: ["忌油漆味"] },
      stages: [{ title: "完工", weightPct: 100, acceptance: "确认", amountYuan: 200 }],
      refundRules: [], evidence: [],
      commission: { platform: 0.1, satisfactionHold: 0 },
      deliveryStandards: [], customNotes: null, arbitrationAgreement: false,
      generatedBy: "structured-fallback", ammoId: "housekeeping-v1", protocolDefId: "protocol_housekeeping",
    };
    const offlineMd = buildContractMarkdownFromTerms(baseTerms, null);
    expect(offlineMd).toContain("严禁服务方私自垫付");
    expect(validateContractMarkdownNumbers(offlineMd, { amountYuan: 200, warrantyDays: 0 })).toBe(true);
    const onlineMd = buildContractMarkdownFromTerms(
      { ...baseTerms, bizParams: { onlineOnly: true, householdTaboos: ["忌油漆味"] } },
      null,
    );
    expect(onlineMd).not.toContain("严禁服务方私自垫付药费");
  });
});
