import { describe, expect, it, vi, beforeEach } from "vitest";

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
    (req: Request) => fn(req, { id: "admin-or-not-1" }),
}));

let isAdmin = true;
const traceRows = [
  {
    id: 7,
    name: "client_error_trace",
    value: 1,
    tags: { ref: "REF-ABCDEFGH", route: "/admin/disputes", kind: "TypeError", source: "admin", phone: "13812345678" },
    created_at: "2026-12-28T10:00:00Z",
  },
];

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      if (table === "profiles") {
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({ data: isAdmin ? { role: "admin", roles: null } : { role: "customer", roles: null } }),
        };
        return chain;
      }
      if (table === "metric_events") {
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: () => chain,
          then: (res: (v: unknown) => void) => res({ data: traceRows, error: null }),
        };
        return chain;
      }
      throw new Error(`unexpected ${table}`);
    },
  }),
}));

const { GET } = await import("./route");

function getReq(qs: string) {
  return new Request(`http://localhost/api/admin/error-traces?${qs}`);
}

beforeEach(() => {
  isAdmin = true;
});

describe("GET /api/admin/error-traces（第5刀按码排查）", () => {
  it("管理员按 REF 精确检索：只回白名单诊断字段（phone 标签被剥离）", async () => {
    const res = await GET(getReq("ref=REF-ABCDEFGH"));
    expect(res.status).toBe(200);
    const j = (await res.json()) as { ref: string; traces: Array<Record<string, unknown>> };
    expect(j.ref).toBe("REF-ABCDEFGH");
    expect(j.traces).toHaveLength(1);
    expect(j.traces[0]).toMatchObject({ ref: "REF-ABCDEFGH", route: "/admin/disputes", kind: "TypeError", source: "admin" });
    expect(JSON.stringify(j)).not.toContain("13812345678");
  });

  it("非管理员 → 403（严格鉴权）", async () => {
    isAdmin = false;
    const res = await GET(getReq("ref=REF-ABCDEFGH"));
    expect(res.status).toBe(403);
  });

  it("REF 格式不合法 → 400", async () => {
    const res = await GET(getReq("ref=nope"));
    expect(res.status).toBe(400);
    const res2 = await GET(getReq(""));
    expect(res2.status).toBe(400);
  });
});
