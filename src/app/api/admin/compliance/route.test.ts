import { beforeEach, describe, expect, it, vi } from "vitest";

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
    (req: Request) => fn(req, { id: "admin-1" }),
}));

let profileRow: Record<string, unknown> | null = { role: "admin", roles: null };
let whitelistInserts: Array<Record<string, unknown>> = [];
let insertSeq = 0;

function builder(table: string) {
  if (table === "profiles") {
    const b: Record<string, unknown> = {
      select: () => b,
      eq: () => b,
      maybeSingle: async () => ({ data: profileRow, error: null }),
    };
    return b;
  }
  if (table === "compliance_whitelist") {
    let payload: Record<string, unknown> | null = null;
    const b: Record<string, unknown> = {
      select: () => b,
      insert: (row: Record<string, unknown>) => {
        payload = row;
        whitelistInserts.push(row);
        return b;
      },
      single: async () => ({
        data: { id: `wl-${++insertSeq}`, ...(payload ?? {}) },
        error: null,
      }),
    };
    return b;
  }
  throw new Error(`unexpected table ${table}`);
}

const svc = { from: (table: string) => builder(table) };
vi.mock("@/lib/supabase-client", () => ({ getServiceClient: () => svc }));

const { POST } = await import("./route");

function makeReq(body: Record<string, unknown>) {
  return new Request("http://localhost:3000/api/admin/compliance", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  profileRow = { role: "admin", roles: null };
  whitelistInserts = [];
});

describe("POST /api/admin/compliance 加白 · 4A 危险词条拦截", () => {
  it("含硬拦截根词的 pattern → 400 DANGEROUS_WHITELIST_PATTERN 且零写入", async () => {
    const res = await POST(makeReq({ pattern: "出售毒品" }));
    const json = (await res.json()) as { code?: string };
    expect(res.status).toBe(400);
    expect(json.code).toBe("DANGEROUS_WHITELIST_PATTERN");
    expect(whitelistInserts).toHaveLength(0);
  });

  it("通配/过短/泛类目 pattern → 400 零写入", async () => {
    for (const pattern of ["%", "服", "按摩"]) {
      const res = await POST(makeReq({ pattern }));
      expect(res.status).toBe(400);
    }
    expect(whitelistInserts).toHaveLength(0);
  });

  it("具体软规则短语 → 201 正常入白", async () => {
    const res = await POST(makeReq({ pattern: "丝袜摄影造型", scene: "摄影活动" }));
    expect(res.status).toBe(201);
    expect(whitelistInserts).toHaveLength(1);
    expect(whitelistInserts[0].pattern).toBe("丝袜摄影造型");
  });

  it("非管理员 → 403 零写入", async () => {
    profileRow = { role: "provider", roles: null };
    const res = await POST(makeReq({ pattern: "丝袜摄影造型" }));
    expect(res.status).toBe(403);
    expect(whitelistInserts).toHaveLength(0);
  });
});
