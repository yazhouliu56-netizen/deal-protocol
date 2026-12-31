import { beforeEach, describe, expect, it, vi } from "vitest";

const complete = vi.fn();
vi.mock("@/adapters/ai/gateway/engine", () => ({
  completeText: (opts: unknown) => complete(opts),
}));

const { councilArbitrate } = await import("./council-arbitrator");

const REQ = {
  disputeId: "d-med",
  tier: "MEDIUM" as const,
  contractAmount: 200,
  serviceTitle: "家政保洁",
  initiatorId: "cust1",
  responderId: "prov1",
  reason: "服务未交付，申请退款",
  evidence: "未交付、未完成、损坏、缺件、失约，均有照片",
};

const MODEL = "gemini-3.5-flash";

function outcome(payload: Record<string, unknown>, fenced = false) {
  const json = JSON.stringify(payload);
  return {
    ok: true,
    content: fenced ? "```json\n" + json + "\n```" : json,
    provider: "gemini-heavy",
    model: MODEL,
  };
}

function systemOf(opts: unknown): string {
  const msgs = (opts as { messages?: Array<{ content?: unknown }> }).messages ?? [];
  return typeof msgs[0]?.content === "string" ? msgs[0].content : "";
}

/** 按系统提示分发三视角/协调员的 mock 实现。 */
function wireMock(map: {
  strict?: unknown;
  consumer?: unknown;
  practical?: unknown;
  coordinator?: unknown;
}) {
  complete.mockImplementation(async (opts: unknown) => {
    const sys = systemOf(opts);
    if (sys.includes("协调员")) return map.coordinator ?? { ok: false, content: "", detail: "coordinator down" };
    if (sys.includes("严格依法")) return map.strict ?? { ok: false, content: "", detail: "down" };
    if (sys.includes("保护消费者")) return map.consumer ?? { ok: false, content: "", detail: "down" };
    if (sys.includes("务实的商业仲裁员")) return map.practical ?? { ok: false, content: "", detail: "down" };
    return { ok: false, content: "", detail: "unknown persona" };
  });
}

beforeEach(() => {
  complete.mockReset();
});

describe("councilArbitrate 4A 真投票", () => {
  it("协调员终裁全退：整数分守恒 + 真实模型标注 + loserId 指向服务方（responder）", async () => {
    wireMock({
      strict: outcome({ resolution: "证据不足不支持留款", providerAmount: 0, customerAmount: 200, loser: "provider", confidence: 0.9, reasoning: "完全未交付" }),
      consumer: outcome({ resolution: "全额退款", providerAmount: 50, customerAmount: 150, loser: "provider", confidence: 0.85, reasoning: "未达预期" }),
      practical: outcome({ resolution: "全退收场", providerAmount: 0, customerAmount: 200, loser: "provider", confidence: 0.8, reasoning: "无履约成本" }),
      coordinator: outcome({ resolution: "终裁全额退款", providerAmount: 0, customerAmount: 200, loser: "provider" }),
    });
    const v = await councilArbitrate(REQ);
    expect(Math.round((v.providerAmount + v.customerAmount) * 100)).toBe(20000);
    expect(v.providerAmount).toBe(0);
    expect(v.customerAmount).toBe(200);
    expect(v.loserId).toBe("prov1");
    expect(v.source).toBe("council");
    expect(v.modelId).toBe(MODEL);
    expect(v.councilVotes).toHaveLength(3);
    expect(v.councilVotes?.every((c) => c.model === MODEL)).toBe(true);
    expect(v.councilVotes?.every((c) => c.model !== "gpt-4o-mini")).toBe(true);
    // 全部走 judge 档 + 原生 JSON 协议
    for (const call of complete.mock.calls) {
      const opts = call[0] as { task?: string; jsonMode?: boolean };
      expect(opts.task).toBe("judge");
      expect(opts.jsonMode).toBe(true);
    }
  });

  it("协调员不可用：中位数合成 + 多数票 loser（部分分配 loser 为空）", async () => {
    wireMock({
      strict: outcome({ resolution: "留八成", providerAmount: 160, customerAmount: 40, loser: "none", confidence: 0.7, reasoning: "已部分交付" }),
      consumer: outcome({ resolution: "留九成", providerAmount: 180, customerAmount: 20, loser: "none", confidence: 0.6, reasoning: "围栏 JSON 应被权威提取" }, true),
      practical: outcome({ resolution: "全留", providerAmount: 200, customerAmount: 0, loser: "customer", confidence: 0.65, reasoning: "验收通过" }),
      coordinator: { ok: false, content: "", detail: "down" },
    });
    const v = await councilArbitrate(REQ);
    expect(v.providerAmount).toBe(180);
    expect(v.customerAmount).toBe(20);
    expect(Math.round((v.providerAmount + v.customerAmount) * 100)).toBe(20000);
    expect(v.loserId).toBe("");
    expect(v.councilVotes).toHaveLength(3);
    expect(v.councilVotes?.[1].loser).toBe("none");
  });

  it("仅一票可用：降级单票合成且如实标注（不虚构其余视角）", async () => {
    wireMock({
      strict: outcome({ resolution: "留六成", providerAmount: 120, customerAmount: 80, loser: "none", confidence: 0.75, reasoning: "部分履约" }),
    });
    const v = await councilArbitrate(REQ);
    expect(v.providerAmount).toBe(120);
    expect(v.customerAmount).toBe(80);
    expect(v.councilVotes).toHaveLength(1);
    expect(v.councilVotes?.[0].persona).toBe("strict_judge");
    expect(v.modelId).toBe(MODEL);
    expect(v.source).toBe("council");
  });

  it("第1C刀双向质证：三视角与协调员提示词同时含双方归一证据、脱敏掩码、无对象串", async () => {
    wireMock({
      strict: outcome({ resolution: "留五成", providerAmount: 100, customerAmount: 100, loser: "none", confidence: 0.9, reasoning: "双方已质证" }),
      consumer: outcome({ resolution: "全退", providerAmount: 0, customerAmount: 200, loser: "provider", confidence: 0.9, reasoning: "未交付" }),
      practical: outcome({ resolution: "留五成", providerAmount: 100, customerAmount: 100, loser: "none", confidence: 0.9, reasoning: "折中" }),
      coordinator: outcome({ resolution: "终裁五成", providerAmount: 100, customerAmount: 100, loser: "none" }),
    });
    const req2 = {
      ...REQ,
      evidence: { text: "未交付，电话13800138000", photos: ["a.jpg", "b.jpg"] } as unknown,
      responderEvidence: { text: "已交付完成，身份证110101199001011234", photos: ["c.jpg"] } as unknown,
    };
    await councilArbitrate(req2);
    const userPromptsOf = (needle: string) =>
      complete.mock.calls
        .map((c) => c[0] as { messages?: Array<{ content?: unknown }>; system?: string })
        .filter((o) => String(o.messages?.[0]?.content ?? "").includes(needle))
        .map((o) => String(o.messages?.[1]?.content ?? ""));
    const personaPrompts = userPromptsOf("严格依法");
    expect(personaPrompts.length).toBeGreaterThan(0);
    for (const p of personaPrompts) {
      expect(p).toContain("发起方证据陈述：未交付");
      expect(p).toContain("被投诉方反证陈述：已交付完成");
      expect(p).toContain("图片凭证 2 张");
      expect(p).toContain("图片凭证 1 张");
      expect(p).not.toContain("13800138000");
      expect(p).not.toContain("110101199001011234");
      expect(p).not.toContain("[object Object]");
    }
    const coordinatorPrompts = userPromptsOf("协调员");
    expect(coordinatorPrompts.length).toBe(1);
    expect(coordinatorPrompts[0]).toContain("发起方证据陈述：未交付");
    expect(coordinatorPrompts[0]).toContain("被投诉方反证陈述：已交付完成");
    expect(coordinatorPrompts[0]).not.toContain("13800138000");
  });

  it("无可用模型：诚实回落规则引擎（rule-engine 标注、守恒、loser 由份额推导）", async () => {
    complete.mockResolvedValue({ ok: false, content: "", detail: "no providers" });
    const v = await councilArbitrate(REQ);
    expect(v.source).toBe("council-rule-fallback");
    expect(v.modelId).toBe("rule-engine");
    expect(v.councilVotes).toEqual([]);
    expect(Math.round((v.providerAmount + v.customerAmount) * 100)).toBe(20000);
    // 证据含 未交付/未完成/损坏/缺件/失约 五个买家信号 → provider 份额被压到 0 → loser=服务方
    expect(v.providerAmount).toBe(0);
    expect(v.loserId).toBe("prov1");
  });
});
