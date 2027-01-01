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
    (req: Request, ctx?: unknown) => fn(req, { id: "cust1" }, ctx ?? { params: Promise.resolve({ id: "ct1" }) }),
}));

vi.mock("@/lib/membership/service", () => ({
  loadEffectiveMembership: async () => ({
    holderUserId: "prov1",
    view: { active: true, monthlyCommissionSavedYuan: 0 },
  }),
  findUsableFeeWaiverVoucher: async () => ({ discountPct: 100 }),
  findUsableRescheduleCard: async () => null,
}));

type Row = Record<string, unknown>;
let demandRow: Row = {};

function chain(table: string) {
  const single =
    table === "contracts"
      ? {
          id: "ct1", customer_id: "cust1", provider_id: "prov1", terms: "{}",
          account_group_id: null, is_direct_contract: false,
          demand_partner_org_id: null, supply_partner_org_id: null,
          is_zero_commission_buddy: false, demand_id: "d1",
        }
      : table === "demands"
        ? demandRow
        : null;
  const rows = table === "group_members" ? [] : [];
  const c: Record<string, unknown> = {
    select: () => c,
    eq: () => c,
    order: () => c,
    limit: () => c,
    maybeSingle: async () => ({ data: single, error: null }),
    then: (res: (v: unknown) => void) => res({ data: rows, error: null }),
  };
  return c;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (t: string) => chain(t) }),
}));

const { GET } = await import("./route");

function getReq() {
  return new Request("http://x/api/contracts/ct1/fee-waiver-preview");
}
const ctx = { params: Promise.resolve({ id: "ct1" }) };

beforeEach(() => { demandRow = { target_provider_id: null, rebook_from_contract_id: null }; });

describe("GET fee-waiver-preview 第2-2A刀补贴禁叠", () => {
  it("普通首单：免服务费券可用 available=true", async () => {
    const res = (await GET(getReq(), ctx)) as { status: number; json: () => Promise<{ available: boolean }> };
    expect(res.status).toBe(200);
    expect((await res.json()).available).toBe(true);
  });

  it("定向单：免服务费券禁叠 available=false", async () => {
    demandRow = { target_provider_id: "prov1", rebook_from_contract_id: null };
    const res = (await GET(getReq(), ctx)) as { status: number; json: () => Promise<{ available: boolean }> };
    expect(res.status).toBe(200);
    expect((await res.json()).available).toBe(false);
  });

  it("复约建单（rebook 来源）：免服务费券禁叠 available=false", async () => {
    demandRow = { target_provider_id: null, rebook_from_contract_id: "ct-old" };
    const res = (await GET(getReq(), ctx)) as { status: number; json: () => Promise<{ available: boolean }> };
    expect(res.status).toBe(200);
    expect((await res.json()).available).toBe(false);
  });
});
