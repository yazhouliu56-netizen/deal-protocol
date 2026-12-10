/**
 * 3C dev-expire 考卷：非生产当事方一键过期闭环；生产环境 404 禁闭；非当事方 403。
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

let contractRow: Record<string, unknown> | null;
let voidedUpdate = false;

function chain(final: { data: unknown; error?: unknown }) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "limit"]) b[m] = vi.fn(() => b);
  b.update = vi.fn(() => b);
  b.insert = vi.fn(async () => ({ error: null }));
  b.select = vi.fn(() => b);
  b.single = vi.fn(async () => final);
  b.maybeSingle = vi.fn(async () => final);
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
    Promise.resolve(final).then(res, rej);
  return b;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      if (table === "contracts") {
        return {
          ...chain({ data: [{ id: "c-1" }] }),
          select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: contractRow, error: null }) }) }),
          update: () => {
            voidedUpdate = true;
            return chain({ data: [{ id: "c-1" }] });
          },
        };
      }
      return chain({ data: [{ id: "x-1" }], error: null });
    },
  }),
}));

const { POST } = await import("./route");
const ctx = { params: Promise.resolve({ id: "c-1" }) };
const savedEnv = process.env.NODE_ENV;
function setNodeEnv(v: string) {
  (process.env as Record<string, string>).NODE_ENV = v;
}

function makeReq(user: string | null = "cust-1"): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  return new Request("http://localhost:3000/api/contracts/c-1/dev-expire", {
    method: "POST",
    headers,
    body: JSON.stringify({}),
  });
}

beforeEach(() => {
  setNodeEnv("development");
  voidedUpdate = false;
  contractRow = {
    id: "c-1",
    demand_id: "d-1",
    customer_id: "cust-1",
    provider_id: "prov-1",
    fund_status: "PENDING_HELD",
    negotiation_status: "DRAFT",
    payment_deadline: new Date(Date.now() + 86_400_000).toISOString(),
  };
});

describe("POST /api/contracts/[id]/dev-expire · 本地测试捷径", () => {
  it("正向：当事方调用 → 立即过期并作废合同", async () => {
    const res = await POST(makeReq(), ctx);
    const json = (await res.json()) as { ok: boolean; expired: boolean };
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.expired).toBe(true);
    expect(voidedUpdate).toBe(true);
  });

  it("负向：非当事方 → 403", async () => {
    const res = await POST(makeReq("stranger"), ctx);
    expect(res.status).toBe(403);
  });

  it("负向：生产环境 → 404 禁闭", async () => {
    setNodeEnv("production");
    try {
      const res = await POST(makeReq(), ctx);
      expect(res.status).toBe(404);
    } finally {
      if (savedEnv) setNodeEnv(savedEnv);
    }
  });
});
