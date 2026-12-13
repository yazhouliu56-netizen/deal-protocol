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
  withAuth: (fn: (req: Request, user: { id: string }, ...a: unknown[]) => unknown) =>
    (req: Request, ctx?: unknown) =>
      fn(req, { id: "provider-1" }, ctx ?? { params: Promise.resolve({ id: "d-1" }) }),
}));

const updatePayloads: Array<Record<string, unknown>> = [];
let demand: Record<string, unknown> | null = null;
let protoBiz: Record<string, unknown> = {};

function chain(rows: unknown[], single: unknown) {
  const c: Record<string, unknown> = {
    select: () => c,
    eq: () => c,
    order: () => c,
    limit: () => c,
    maybeSingle: async () => ({ data: single ?? rows[0] ?? null, error: null }),
    single: async () => ({ data: single ?? rows[0] ?? null, error: null }),
    update: (row: Record<string, unknown>) => {
      updatePayloads.push(row);
      return c;
    },
    insert: () => Promise.resolve({ error: null }),
    then: (res: (v: unknown) => void) => res({ data: rows, error: null }),
  };
  return c;
}

vi.mock("@/lib/supabase-route-client", () => ({
  getRouteClient: async () => ({
    from: (table: string) => {
      if (table === "demands") return chain([{ id: "d-1" }], demand);
      if (table === "contracts") return chain([{ id: "c1", fund_status: "HELD" }], { fund_status: "HELD" });
      throw new Error(`unexpected route table ${table}`);
    },
  }),
}));

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      if (table === "protocols") return chain([], { category_fields: { bizParams: protoBiz } });
      if (table === "contract_messages") return chain([], null);
      throw new Error(`unexpected svc table ${table}`);
    },
  }),
}));

const { PATCH } = await import("./route");

function patchReq(body: Record<string, unknown>) {
  return new Request("http://localhost/api/demands/d-1/status", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  updatePayloads.length = 0;
  protoBiz = {};
  demand = {
    id: "d-1", status: "ARRIVED", matched_provider_id: "provider-1",
    latitude: 30.5728, longitude: 104.0668,
    arrival_code: "1234", arrival_confirmed_at: null, arrival_distance_m: 900,
    protocol_id: "p-1",
  };
});

describe("履约推进防假到场（模块5）", () => {
  it("未确认/无码/远距定位 → STARTED 被 409 拦下", async () => {
    const res = await PATCH(patchReq({ nextStatus: "STARTED" }));
    const j = (await res.json()) as { error: string };
    expect(res.status).toBe(409);
    expect(j.error).toBe("ARRIVAL_NOT_VERIFIED");
  });

  it("核销码正确 → STARTED 放行", async () => {
    const res = await PATCH(patchReq({ nextStatus: "STARTED", arrivalCode: "1234" }));
    expect(res.status).toBe(200);
    expect(updatePayloads.some((u) => u.status === "STARTED")).toBe(true);
  });

  it("需求方已确认到达 → STARTED 放行", async () => {
    demand = { ...(demand as object), arrival_confirmed_at: "2026-12-13T10:00:00Z" };
    const res = await PATCH(patchReq({ nextStatus: "STARTED" }));
    expect(res.status).toBe(200);
  });

  it("纯线上单：禁走出发步骤，直达 STARTED", async () => {
    protoBiz = { onlineOnly: true };
    demand = { ...(demand as object), status: "ASSIGNED", arrival_confirmed_at: null };
    const bad = await PATCH(patchReq({ nextStatus: "DEPARTED" }));
    expect(bad.status).toBe(400);
    const ok = await PATCH(patchReq({ nextStatus: "STARTED" }));
    expect(ok.status).toBe(200);
  });

  it("ARRIVED 附定位生成距离并落库核销码", async () => {
    demand = { ...(demand as object), status: "DEPARTED", arrival_code: null, arrival_distance_m: null };
    const res = await PATCH(patchReq({ nextStatus: "ARRIVED", latitude: 30.5728, longitude: 104.0668 }));
    expect(res.status).toBe(200);
    const upd = updatePayloads.find((u) => u.status === "ARRIVED");
    expect(upd?.arrival_distance_m).toBeLessThan(50);
    expect(String(upd?.arrival_code ?? "")).toMatch(/^\d{4}$/);
  });
});
