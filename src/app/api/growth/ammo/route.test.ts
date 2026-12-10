/**
 * Phase0 F-03：growth/ammo 实验台收口 withAuth——无登录 401 不烧配额；登录后正常量产。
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

const generateMock = vi.fn(async () => ({
  ok: true, ammoId: "x-ai-v1", attempts: 1, latencyMs: 5, provider: "mock",
}));
vi.mock("@/adapters/ai/sentence-to-ammo", () => ({
  generateAmmoFromSentence: (...args: unknown[]) => generateMock(...(args as [])),
}));

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: () => ({ insert: async () => ({ error: null }) }),
  }),
}));

const { POST } = await import("./route");

function makeReq(user: string | null = "lab-user-1"): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  return new Request("http://localhost:3000/api/growth/ammo", {
    method: "POST",
    headers,
    body: JSON.stringify({ sentence: "周六下午上门装机预算80" }),
  });
}

describe("POST /api/growth/ammo · Phase0 F-03 登录门禁", () => {
  beforeEach(() => generateMock.mockClear());

  it("负向：无登录态 → 401 不调量产", async () => {
    const res = await POST(makeReq(null));
    expect(res.status).toBe(401);
    expect(generateMock).not.toHaveBeenCalled();
  });

  it("正向：登录后正常返回量产结果（含 compiled 预览）", async () => {
    const res = await POST(makeReq());
    const json = (await res.json()) as { ok: boolean; ammoId: string; compiled: unknown };
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.ammoId).toBe("x-ai-v1");
    expect(json.compiled).toBeDefined();
  });
});
