/**
 * Phase0 F-03：judge 收口 withAuth——无登录 401 不调模型；登录后无 provider
 * 时回落规则引擎（source=mock）仍 200，确定性护栏不裸奔。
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

const completeTextMock = vi.fn(async () => ({ ok: false, content: "", detail: "no providers" }));
vi.mock("@/adapters/ai/gateway/engine", () => ({
  completeText: (...args: unknown[]) => completeTextMock(...(args as [])),
}));

const { POST } = await import("./route");

function makeReq(user: string | null = "judge-user-1"): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  return new Request("http://localhost:3000/api/judge", {
    method: "POST",
    headers,
    body: JSON.stringify({
      reason: "late",
      evidence: "约定 14:00 到场，实际 15:30 到达且无提前告知",
      responderText: "路上堵车",
      amountYuan: 200,
      promiseHints: [],
    }),
  });
}

describe("POST /api/judge · Phase0 F-03 登录门禁", () => {
  beforeEach(() => completeTextMock.mockClear());

  it("负向：无登录态 → 401 不调模型", async () => {
    const res = await POST(makeReq(null));
    expect(res.status).toBe(401);
    expect(completeTextMock).not.toHaveBeenCalled();
  });

  it("正向：登录后无 provider → 规则引擎回落 200（settlement 护栏守恒）", async () => {
    const res = await POST(makeReq());
    const json = (await res.json()) as {
      source: string;
      verdict: { refundPct: number; settlement?: unknown };
    };
    expect(res.status).toBe(200);
    expect(json.source).toBe("mock");
    expect(json.verdict.settlement).toBeDefined();
  });
});
