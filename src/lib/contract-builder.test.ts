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

import { generateSmartAgreement, deriveProtocolDefId } from "./contract-builder";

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
        markdown: "# 智能协议\n\n## 交付与验收\n厨房深度保洁全流程服务，油烟机与灶台焕然一新，验收标准以拍照留证为准，客户确认后进入结算。\n".repeat(4),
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
});
