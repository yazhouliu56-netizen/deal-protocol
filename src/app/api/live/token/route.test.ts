import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }) => unknown) =>
    async (req: Request, user: { id: string }) => fn(req, user),
}));

const state = { row: null as Record<string, unknown> | null, upserts: [] as Array<Record<string, unknown>> };

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: () => {
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = () => b;
      b.maybeSingle = async () => ({ data: state.row, error: null });
      b.upsert = (row: Record<string, unknown>) => {
        state.upserts.push(row);
        return Promise.resolve({ error: null });
      };
      return b;
    },
  }),
}));

// 无真实 Key 时：配额闸在签发前拦截，放行则落到 503（证明未被配额误拦）
const prevKey = process.env.GEMINI_API_KEY;
delete process.env.GEMINI_API_KEY;
afterAll(() => {
  if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
});

const { POST } = await import("./route");

function req(userTag: string, body: Record<string, unknown> = {}) {
  const r = new Request("http://x/api/live/token", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-forwarded-for": `203.0.113.${userTag}` },
    body: JSON.stringify(body),
  });
  return { r, user: { id: `user-${userTag}` } };
}

beforeEach(() => {
  state.row = null;
  state.upserts = [];
});

describe("Live 每日配额（模块8）", () => {
  it("当日会话数达上限 → 429 LIVE_QUOTA_EXCEEDED（含结构化 quota）", async () => {
    state.row = { session_count: 10, reconnect_count: 0, estimated_seconds: 600 };
    const { r, user } = req("11");
    const res = await POST(r, user);
    expect(res.status).toBe(429);
    const j = (await res.json()) as { code?: string; quota?: { dailyLimit?: number } };
    expect(j.code).toBe("LIVE_QUOTA_EXCEEDED");
    expect(j.quota?.dailyLimit).toBe(10);
  });

  it("受控重连免扣：已达会话上限但重连次数未超（< 会话数×2）→ 不被 429 拦（落到未配置 503）", async () => {
    state.row = { session_count: 10, reconnect_count: 3, estimated_seconds: 600 };
    const { r, user } = req("12", { reconnect: true });
    const res = await POST(r, user);
    expect(res.status).toBe(503);
  });

  it("重连超免扣上限 → 按新会话拦截 429", async () => {
    state.row = { session_count: 2, reconnect_count: 4, estimated_seconds: 900 };
    const { r, user } = req("13", { reconnect: true });
    const res = await POST(r, user);
    expect(res.status).toBe(429);
  });
});
