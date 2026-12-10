/**
 * Phase0 F-03：waves/chat 游客 AI——同 IP 超频触发 429（20/min，先于 body 校验计数）。
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

const streamChatMock = vi.fn(async () => ({ status: 503, error: "unused in guard test" }));
vi.mock("@/adapters/ai/gateway/engine", () => ({
  streamChat: (...args: unknown[]) => streamChatMock(...(args as [])),
  completeText: async () => ({ ok: false, content: "", detail: "unused" }),
}));

const { POST } = await import("./route");

function makeReq(ip: string): Request {
  return new Request("http://localhost:3000/api/waves/chat", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify({}),
  });
}

describe("POST /api/waves/chat · Phase0 F-03 IP 限流", () => {
  it("同 IP 第 21 次调用 → 429 且不调模型", async () => {
    const ip = "203.0.113.7";
    let lastStatus = 0;
    for (let i = 0; i < 21; i++) {
      const res = await POST(makeReq(ip));
      lastStatus = res.status;
      if (i < 20) expect(res.status).toBe(400);
    }
    expect(lastStatus).toBe(429);
    expect(streamChatMock).not.toHaveBeenCalled();
  });
});
