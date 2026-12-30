import { beforeEach, describe, expect, it, vi } from "vitest";

const complete = vi.fn();
vi.mock("@/adapters/ai/gateway/engine", () => ({
  completeText: (opts: unknown) => complete(opts),
}));

const { enhanceWarrantyScopeAdvice, enhanceRevisionScopeAdvice } = await import("./scope-semantic");

function userTextOf(call: unknown[]): string {
  const opts = call[0] as { messages?: Array<{ content?: unknown }> };
  return String(opts.messages?.[1]?.content ?? "");
}

beforeEach(() => {
  complete.mockReset();
});

describe("enhanceWarrantyScopeAdvice 4B 语义增强", () => {
  it("pure=manual 时走 judge 结构化判定，且入模文本脱敏、4000ms 短超时", async () => {
    complete.mockResolvedValue({
      ok: true,
      content: JSON.stringify({
        recommendation: "uphold_scope", score: 82,
        rationale: ["申辩指向另一部位新损坏，与原合同范围不符"],
      }),
      provider: "gemini-heavy",
      model: "gemini-2.5-flash",
    });
    const r = await enhanceWarrantyScopeAdvice({
      contractCategory: "家电维修",
      claimReason: "洗衣机还是漏水请处理",
      providerReason: "这处不太对吧，电话13812345678再议",
      customerPhotoCount: 1,
      providerPhotoCount: 1,
    });
    // 前置纯函数无明确信号 → manual 中档，语义判定接管
    expect(r.recommendation).toBe("uphold_scope");
    expect(r.score).toBe(82);
    const opts = complete.mock.calls[0][0] as { task?: string; jsonMode?: boolean; timeoutMs?: number };
    expect(opts.task).toBe("judge");
    expect(opts.jsonMode).toBe(true);
    expect(opts.timeoutMs).toBe(4000);
    expect(userTextOf(complete.mock.calls[0])).not.toContain("13812345678");
  });

  it("无模型/超时（ok=false）→ 秒回纯函数 manual 结果", async () => {
    complete.mockResolvedValue({ ok: false, content: "", detail: "no providers" });
    const r = await enhanceWarrantyScopeAdvice({
      contractCategory: "家电维修",
      claimReason: "情况不明请处理",
      providerReason: "我觉得不太对",
      customerPhotoCount: 1,
      providerPhotoCount: 1,
    });
    expect(r.recommendation).toBe("manual");
  });

  it("明确档位不调模型（纯函数直用）", async () => {
    const r = await enhanceWarrantyScopeAdvice({
      contractCategory: "同城跑腿",
      claimReason: "电脑屏幕碎了需要赔",
      providerReason: "屏幕新损坏，不属于原合同跑腿范围",
      customerPhotoCount: 1,
      providerPhotoCount: 1,
    });
    expect(r.recommendation).toBe("uphold_scope");
    expect(complete).not.toHaveBeenCalled();
  });
});

describe("enhanceRevisionScopeAdvice 4B 语义增强", () => {
  it("pure=unclear 时走 judge 结构化判定并回填标签", async () => {
    complete.mockResolvedValue({
      ok: true,
      content: JSON.stringify({
        recommendation: "likely_out_of_scope", score: 78,
        rationale: ["诉求要求扩到原协议未约定的新区域"],
      }),
    });
    const r = await enhanceRevisionScopeAdvice({
      scopeSummary: "客厅保洁：厨房无油污",
      comment: "请再看看整体情况",
      round: 2,
    });
    expect(r.recommendation).toBe("likely_out_of_scope");
    expect(r.label).toContain("新增需求");
    expect(r.round).toBe(2);
  });

  it("模型抛错 → 回落纯函数 unclear", async () => {
    complete.mockRejectedValue(new Error("gateway timeout"));
    const r = await enhanceRevisionScopeAdvice({
      scopeSummary: "客厅保洁",
      comment: "请再看看",
      round: 3,
    });
    expect(r.recommendation).toBe("unclear");
    expect(r.round).toBe(3);
  });
});
