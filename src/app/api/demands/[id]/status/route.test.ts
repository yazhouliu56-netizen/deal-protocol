/**
 * 3B Task4：履约推进门禁——合同未全款托管（HELD）时 DEPARTED 等推进一律 409。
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
    (req: Request, ctx?: unknown) =>
      fn(req, { id: "prov-1" }, ctx ?? { params: Promise.resolve({ id: "d-1" }) }),
}));

let fundStatus: string | null = "HELD";
let demandUpdateCalls = 0;

vi.mock("@/lib/supabase-route-client", () => ({
  getRouteClient: async () => ({
    from: (table: string) => {
      if (table === "contracts") {
        return {
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: () => ({
                  maybeSingle: async () => ({
                    data: fundStatus ? { fund_status: fundStatus } : null,
                    error: null,
                  }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === "demands") {
        return {
          update: () => {
            demandUpdateCalls += 1;
            const b: Record<string, unknown> = {
              eq: () => b,
              select: async () => ({ data: [{ id: "d-1" }], error: null }),
              then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
                Promise.resolve({ data: [{ id: "d-1" }], error: null }).then(res, rej),
            };
            return b;
          },
        };
      }
      throw new Error(`unexpected ${table}`);
    },
  }),
}));

const { PATCH } = await import("./route");
const ctx = { params: Promise.resolve({ id: "d-1" }) };

function makeReq(nextStatus: string): Request {
  return new Request("http://localhost:3000/api/demands/d-1/status", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ nextStatus }),
  });
}

beforeEach(() => {
  fundStatus = "HELD";
  demandUpdateCalls = 0;
});

describe("PATCH /api/demands/[id]/status · 托管门禁", () => {
  it("正向：合同 HELD → DEPARTED 放行", async () => {
    const res = await PATCH(makeReq("DEPARTED"), ctx);
    expect(res.status).toBe(200);
    expect(demandUpdateCalls).toBe(1);
  });

  it("负向：未托管 PENDING_HELD → 409 CONTRACT_NOT_ESCROWED 不写库", async () => {
    fundStatus = "PENDING_HELD";
    const res = await PATCH(makeReq("DEPARTED"), ctx);
    const json = (await res.json()) as { error: string };
    expect(res.status).toBe(409);
    expect(json.error).toBe("CONTRACT_NOT_ESCROWED");
    expect(demandUpdateCalls).toBe(0);
  });

  it("负向：无合同 → 409 不写库", async () => {
    fundStatus = null;
    const res = await PATCH(makeReq("DEPARTED"), ctx);
    expect(res.status).toBe(409);
    expect(demandUpdateCalls).toBe(0);
  });
});
