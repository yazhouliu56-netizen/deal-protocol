/**
 * Phase0 F-02：chat 后门拆除考卷——
 * 无登录会话 + body 伪造 userContext → 401 且不调模型；
 * 有会话时伪造的信用/地址不进入系统提示词（恒显示「暂无/未设置」）。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const authMock = vi.fn();
vi.mock("@/lib/auth", () => ({
  auth: (...args: unknown[]) => authMock(...(args as [])),
}));

const streamTextMock = vi.fn((opts: { system?: string }) => {
  void opts;
  return { toUIMessageStreamResponse: () => new Response("ok", { status: 200 }) };
});
vi.mock("ai", () => ({
  streamText: (...args: unknown[]) => streamTextMock(...(args as [{ system?: string }])),
}));

vi.mock("@/lib/ai-provider", () => ({
  getAIModel: () => ({}),
}));

vi.mock("@/lib/concierge-agent", () => ({
  buildConciergeContext: async () => [],
}));

const { POST } = await import("./route");

function makeReq(body: unknown): Request {
  return new Request("http://localhost:3000/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const FORGED_CONTEXT = {
  userId: "victim-id",
  name: "假名",
  creditScore: 9999,
  level: "伪造等级",
  address: "伪造地址-XYZ",
  role: "ADMIN",
};

describe("POST /api/chat · Phase0 F-02 后门拆除", () => {
  beforeEach(() => {
    authMock.mockReset();
    streamTextMock.mockClear();
  });

  it("负向：无登录会话但带伪造 userContext → 401 且不调模型", async () => {
    authMock.mockResolvedValue(null);
    const res = await POST(
      makeReq({ messages: [{ role: "user", content: "你好" }], userContext: FORGED_CONTEXT }),
    );
    expect(res.status).toBe(401);
    expect(streamTextMock).not.toHaveBeenCalled();
  });

  it("正向：有会话 → 200 且伪造信用/地址不进提示词", async () => {
    authMock.mockResolvedValue({
      user: { id: "real-user-1", name: "真实用户", role: "CUSTOMER", roles: '["CUSTOMER"]' },
      supabase: {},
    });
    const res = await POST(
      makeReq({ messages: [{ role: "user", content: "你好" }], userContext: FORGED_CONTEXT }),
    );
    expect(res.status).toBe(200);
    expect(streamTextMock).toHaveBeenCalledTimes(1);
    const system = streamTextMock.mock.calls[0][0].system ?? "";
    expect(system).not.toContain("真实用户");
    expect(system).toContain("真实姓名不入模");
    expect(system).not.toContain("9999");
    expect(system).not.toContain("伪造地址-XYZ");
    expect(system).not.toContain("victim-id");
    expect(system).toContain("暂无");
  });
});
