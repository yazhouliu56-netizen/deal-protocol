/**
 * Phase0 F-02：push/send 必须登录——全广播仅管理员、给他人发送仅管理员、
 * 普通用户仅可给自己发送。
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

vi.mock("web-push", () => ({
  default: {
    setVapidDetails: () => {},
    sendNotification: async () => ({}),
  },
}));

interface FakeProfile { role: string | null; roles: string | null }
interface FakeSub { endpoint: string; p256dh: string; auth: string }
const state: { profile: FakeProfile | null; subs: FakeSub[] } = {
  profile: { role: "demander", roles: null },
  subs: [{ endpoint: "https://push.example/sub-1", p256dh: "k", auth: "a" }],
};

type Builder = {
  select: () => Builder;
  eq: () => Builder;
  maybeSingle: () => Promise<{ data: FakeProfile | null }>;
  then: (
    res: (v: { data: FakeSub[]; error: null }) => unknown,
    rej?: (e: unknown) => unknown,
  ) => Promise<unknown>;
};

function makeBuilder(): Builder {
  const b: Builder = {
    select: () => b,
    eq: () => b,
    maybeSingle: async () => ({ data: state.profile }),
    then: (res, rej) =>
      Promise.resolve({ data: state.subs, error: null }).then(res, rej),
  };
  return b;
}

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => makeBuilder(),
    rpc: async () => ({ error: null }),
  }),
}));

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
process.env.VAPID_PUBLIC_KEY = "test-vapid-public";
process.env.VAPID_PRIVATE_KEY = "test-vapid-private";

const { POST } = await import("./route");

function makeReq(body: unknown, user: string | null = "u-self"): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  return new Request("http://localhost:3000/api/push/send", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  }) as Request;
}

describe("POST /api/push/send · Phase0 F-02 发送权", () => {
  beforeEach(() => {
    state.profile = { role: "demander", roles: null };
    state.subs = [{ endpoint: "https://push.example/sub-1", p256dh: "k", auth: "a" }];
  });

  it("负向：无登录态 → 401", async () => {
    const res = await POST(makeReq({ title: "hi" }, null));
    expect(res.status).toBe(401);
  });

  it("负向：普通用户全广播（无 userId）→ 403", async () => {
    const res = await POST(makeReq({ title: "spam" }));
    expect(res.status).toBe(403);
  });

  it("负向：普通用户给他人发送 → 403", async () => {
    const res = await POST(makeReq({ title: "hi", userId: "victim" }));
    expect(res.status).toBe(403);
  });

  it("正向：普通用户给自己发送 → 200", async () => {
    const res = await POST(makeReq({ title: "hi", userId: "u-self" }));
    const json = (await res.json()) as { ok: boolean; sent: number };
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.sent).toBe(1);
  });

  it("正向：管理员全广播 → 200", async () => {
    state.profile = { role: "admin", roles: null };
    const res = await POST(makeReq({ title: "announce" }));
    expect(res.status).toBe(200);
  });
});
