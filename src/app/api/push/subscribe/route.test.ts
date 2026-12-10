/**
 * Phase0 F-02：push/subscribe 必须登录且绑定恒为会话用户——
 * 自报他人 userId → 403 不写库；本人订阅以会话 id 落库。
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

const upsertMock = vi.fn(async (..._args: unknown[]) => ({ error: null }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => ({ upsert: (...args: unknown[]) => upsertMock(...(args as [])) }),
  }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";

const { POST } = await import("./route");

function makeReq(body: unknown, user: string | null = "u-self"): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  return new Request("http://localhost:3000/api/push/subscribe", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  }) as Request;
}

const VALID_SUB = { endpoint: "https://push.example/sub-1", p256dh: "k", auth: "a" };

describe("POST /api/push/subscribe · Phase0 F-02 登录与本人绑定", () => {
  beforeEach(() => upsertMock.mockClear());

  it("负向：无登录态 → 401 不写库", async () => {
    const res = await POST(makeReq(VALID_SUB, null));
    expect(res.status).toBe(401);
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it("负向：自报他人 userId → 403 不写库", async () => {
    const res = await POST(makeReq({ ...VALID_SUB, userId: "victim" }));
    expect(res.status).toBe(403);
    expect(upsertMock).not.toHaveBeenCalled();
  });

  it("正向：本人订阅以会话 id 落库", async () => {
    const res = await POST(makeReq(VALID_SUB));
    expect(res.status).toBe(200);
    expect(upsertMock).toHaveBeenCalledTimes(1);
    const row = upsertMock.mock.calls[0][0] as unknown as { user_id: string; endpoint: string };
    expect(row.user_id).toBe("u-self");
    expect(row.endpoint).toBe(VALID_SUB.endpoint);
  });
});
