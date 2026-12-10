/**
 * 3B Task4：BOOKED 预约单取消修复考卷——未接单预约单可取消（不再 409），
 * 非发单方拒绝。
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
      fn(req, { id: "cust-1" }, ctx ?? { params: Promise.resolve({ id: "d-1" }) }),
}));

vi.mock("@/lib/demand/unmatched", () => ({
  voidUnmatchedDemand: async () => ({ customRefunded: 0 }),
}));

let demandRow: Record<string, unknown> | null;
let updateInLists: unknown[] = [];

const svcFrom = vi.fn((table: string) => {
  if (table === "demands") {
    return {
      select: () => ({ eq: () => ({ single: async () => ({ data: demandRow, error: null }) }) }),
      update: () => ({
        eq: () => ({
          in: (_col: string, list: unknown) => {
            updateInLists.push(list);
            return Promise.resolve({ error: null });
          },
        }),
      }),
    };
  }
  if (table === "profiles") {
    return { select: () => ({ eq: () => ({ single: async () => ({ data: { vehicle: "twoWheel" }, error: null }) }) }) };
  }
  if (table === "contracts") {
    return {
      select: () => ({ eq: () => ({ order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) }),
      update: () => ({ eq: () => ({ eq: async () => ({ error: null }) }) }),
    };
  }
  throw new Error(`unexpected table ${table}`);
});
vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: svcFrom }),
}));

const { POST } = await import("./route");

function makeReq(): Request {
  return new Request("http://localhost:3000/api/demands/d-1/cancel", { method: "POST" });
}
const ctx = { params: Promise.resolve({ id: "d-1" }) };

beforeEach(() => {
  updateInLists = [];
  demandRow = {
    id: "d-1",
    status: "BOOKED",
    demander_id: "cust-1",
    client_id: "cust-1",
    customer_id: "cust-1",
    matched_provider_id: null,
    fee_status: "uncollected",
    city_tier: 2,
    estimated_arrival_min: null,
    assigned_at: null,
    timeslot_start: new Date(Date.now() + 86_400_000).toISOString(),
  };
});

describe("POST /api/demands/[id]/cancel · BOOKED 修复", () => {
  it("BOOKED 未接单 → 200 CANCELLED（修复前 409）", async () => {
    const res = await POST(makeReq(), ctx);
    const json = (await res.json()) as { success: boolean };
    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(updateInLists[0]).toEqual(expect.arrayContaining(["BOOKED"]));
  });

  it("非发单方 → 403", async () => {
    demandRow = { ...demandRow, demander_id: "other", client_id: "other", customer_id: "other" };
    const res = await POST(makeReq(), ctx);
    expect(res.status).toBe(403);
  });
});
