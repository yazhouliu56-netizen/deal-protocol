import { describe, it, expect, vi } from "vitest";

const callLLMMock = vi.fn();
vi.mock("@/lib/llm", () => ({ callLLM: (...a: unknown[]) => callLLMMock(...a) }));

const { singleArbitrate } = await import("./llm-arbitrator");

const req = {
  disputeId: "d1", tier: "EASY" as const, contractAmount: 200, serviceTitle: "保洁",
  initiatorId: "cust1", responderId: "prov1", reason: "未交付", evidence: "照片",
};

describe("singleArbitrate 整数分守恒", () => {
  it("模型双腿各报全款 → 钳制后和恒等于合同额（不达 200%）", async () => {
    callLLMMock.mockResolvedValue(JSON.stringify({
      resolution: "裁决", providerAmount: 200, customerAmount: 200, loser: "customer", confidence: 0.9,
    }));
    const v = await singleArbitrate(req);
    expect(v.providerAmount + v.customerAmount).toBeCloseTo(200, 2);
    expect(v.providerAmount).toBe(200);
    expect(v.customerAmount).toBe(0);
  });

  it("模型报超额 provider → 钳制到总额，customer 为余数", async () => {
    callLLMMock.mockResolvedValue(JSON.stringify({
      resolution: "裁决", providerAmount: 999, customerAmount: 1, loser: "none", confidence: 0.8,
    }));
    const v = await singleArbitrate(req);
    expect(v.providerAmount + v.customerAmount).toBeCloseTo(200, 2);
  });

  it("第1C刀双向质证：提示词含双方归一证据、PII 掩码、无对象串", async () => {
    callLLMMock.mockResolvedValue(JSON.stringify({
      resolution: "裁决", providerAmount: 100, customerAmount: 100, loser: "none", confidence: 0.9,
    }));
    await singleArbitrate({
      ...req,
      evidence: { text: "未交付，联系13800138000", photos: ["a.jpg"] } as unknown,
      responderEvidence: { text: "已交付", photos: [] } as unknown,
    });
    const prompt = String(callLLMMock.mock.calls.at(-1)?.[1] ?? "");
    expect(prompt).toContain("发起方证据陈述：未交付");
    expect(prompt).toContain("被投诉方反证陈述：已交付");
    expect(prompt).toContain("图片凭证 1 张");
    expect(prompt).not.toContain("13800138000");
    expect(prompt).not.toContain("[object Object]");
  });

  it("正常比例 → 分守恒精确到分", async () => {
    callLLMMock.mockResolvedValue(JSON.stringify({
      resolution: "裁决", providerAmount: 66.666, customerAmount: 133.334, loser: "provider", confidence: 0.85,
    }));
    const v = await singleArbitrate(req);
    expect(Math.round((v.providerAmount + v.customerAmount) * 100)).toBe(20000);
    expect(v.providerAmount).toBe(66.67);
  });
});
