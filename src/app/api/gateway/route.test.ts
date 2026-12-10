/**
 * Phase0 F-03：gateway 统一入口收口 withAuth——无登录 401；登录后 voice-intent 正常分派。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }, ...rest: unknown[]) => unknown) =>
    async (req: Request, ...rest: unknown[]) => {
      const uid = req.headers.get("x-test-user");
      if (!uid) return { status: 401, json: async () => ({ error: "Unauthorized" }) };
      return fn(req, { id: uid }, ...rest);
    },
}));

const jsonChatMock = vi.fn(async () => ({ status: 200, json: { intent: "book", confidence: 0.9 } }));
vi.mock("@/adapters/ai/gateway/engine", () => ({
  jsonChat: (...args: unknown[]) => jsonChatMock(...(args as [])),
  streamChat: async () => ({ status: 503, error: "unused in test" }),
  completeText: async () => ({ ok: false, content: "", detail: "unused" }),
}));

const { POST } = await import("./route");

function makeReq(user: string | null = "gw-user-1"): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  return new Request("http://localhost:3000/api/gateway", {
    method: "POST",
    headers,
    body: JSON.stringify({ task: "voice-intent", text: "明天下午三点保洁" }),
  });
}

describe("POST /api/gateway · Phase0 F-03 登录门禁", () => {
  beforeEach(() => jsonChatMock.mockClear());

  it("负向：无登录态 → 401 不调模型", async () => {
    const res = await POST(makeReq(null));
    expect(res.status).toBe(401);
    expect(jsonChatMock).not.toHaveBeenCalled();
  });

  it("正向：登录后 voice-intent 正常返回 intent", async () => {
    const res = await POST(makeReq());
    const json = (await res.json()) as { intent: { intent: string } };
    expect(res.status).toBe(200);
    expect(json.intent.intent).toBe("book");
  });
});
