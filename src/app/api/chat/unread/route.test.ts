import { describe, it, expect, vi } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: unknown) => fn,
}));

function builder(rows: Array<Record<string, unknown>>) {
  const b: Record<string, unknown> = {};
  const self = () => b;
  b.select = self;
  b.eq = () => b;
  b.neq = () => b;
  b.in = () => b;
  b.is = () => b;
  b.limit = () => b;
  b.then = (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
    Promise.resolve({ data: rows, error: null }).then(res, rej);
  return b;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      if (table === "contracts") {
        // 按 eq 列区分两次查询：customer_id → c1，provider_id → c2
        const b = builder([]);
        b.eq = (col: unknown) => {
          const rows = col === "customer_id" ? [{ id: "c1" }] : [{ id: "c2" }];
          b.then = (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
            Promise.resolve({ data: rows, error: null }).then(res, rej);
          return b;
        };
        return b;
      }
      if (table === "contract_messages") {
        // 按 .in(contract_id 集合) 过滤母表，模拟两侧分别计数
        const master = [{ contract_id: "c1" }, { contract_id: "c1" }, { contract_id: "c2" }];
        const b = builder([]);
        b.in = (col: unknown, ids: unknown) => {
          if (col === "contract_id") {
            const list = Array.isArray(ids) ? (ids as string[]) : [];
            const rows = master.filter((r) => list.includes(r.contract_id));
            b.then = (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
              Promise.resolve({ data: rows, error: null }).then(res, rej);
          }
          return b;
        };
        return b;
      }
      return builder([]);
    },
  }),
}));

const { GET } = await import("./route");

describe("GET /api/chat/unread（模块6 跨页未读聚合）", () => {
  it("双身份合同分别按各自已读列计数，只返回 >0 的合同", async () => {
    const res = await GET(new Request("http://x/api/chat/unread"), { id: "u1" });
    expect(res.status).toBe(200);
    const j = (await res.json()) as { unread: Record<string, number> };
    expect(j.unread).toEqual({ c1: 2, c2: 1 });
  });
});
