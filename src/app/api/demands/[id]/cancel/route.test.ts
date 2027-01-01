import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

const consumeMock = vi.fn(async (..._args: unknown[]) => null);
vi.mock("@/lib/api-auth", () => ({ withAuth: (fn: unknown) => fn }));
vi.mock("@/lib/membership/service", () => ({
  consumeRescheduleWaiverCard: (...a: unknown[]) => consumeMock(...a),
}));
vi.mock("@/lib/settlement/batch20", () => ({
  resolveHouseholdMemberIds: async () => [],
}));
vi.mock("@/lib/demand/unmatched", () => ({
  voidUnmatchedDemand: async () => ({ customRefunded: 0 }),
}));
vi.mock("@/lib/platform/config", () => ({
  getConfig: async () => ({ fees: { cancelBenchmark: { tier2: { twoWheel: 30, fourWheel: 70, etaMin: 25 } } } }),
}));

const assignedAt = new Date(Date.now() - 3600_000).toISOString();
const demandRow = {
  id: "d1", status: "ASSIGNED", demander_id: "cust1", client_id: "cust1", customer_id: "cust1",
  matched_provider_id: "prov1", fee_status: "PAID", city_tier: 2,
  estimated_arrival_min: 30, assigned_at: assignedAt, timeslot_start: null, account_group_id: "fam1",
};

let casRows: unknown[] = [];
let groupMembers: Array<{ user_id: string; member_role: string }> = [];
const groupOwnerId = "owner1";
const svc = {
  from: (table: string) => {
    const c: Record<string, unknown> = {
      select: () => c,
      eq: () => c,
      in: () => c,
      order: () => c,
      limit: () => c,
      single: async () => {
        if (table === "demands") return { data: demandRow, error: null };
        if (table === "profiles") return { data: { vehicle: "twoWheel" }, error: null };
        return { data: null, error: null };
      },
      maybeSingle: async () => {
        if (table === "account_groups") return { data: { owner_user_id: groupOwnerId }, error: null };
        return { data: { id: "ct1", protocol_id: null, ammo_id: null, amount: 200, fund_status: "HELD" }, error: null };
      },
      update: () => ({
        eq: () => ({
          in: () => ({
            select: async () => ({ data: casRows, error: null }),
            then: (res: (v: unknown) => void) => res({ data: casRows, error: null }),
          }),
        }),
      }),
      then: (res: (v: unknown) => void) => res({ data: table === "group_members" ? groupMembers : casRows, error: null }),
    };
    return c;
  },
};
vi.mock("@/lib/supabase-client", () => ({ getServiceClient: () => svc }));

const { POST } = await import("./route");
const user = { id: "cust1" };

function req() {
  return new Request("http://x/api/demands/d1/cancel", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
}
const params = { params: Promise.resolve({ id: "d1" }) };

beforeEach(() => {
  consumeMock.mockClear();
  casRows = [];
  demandRow.account_group_id = "fam1";
  groupMembers = [
    { user_id: "cust1", member_role: "elder_member" },
    { user_id: "payer1", member_role: "payer_admin" },
    { user_id: "owner1", member_role: "payer_admin" },
  ];
});

describe("POST /api/demands/[id]/cancel CAS", () => {
  it("demand CAS 0 行 → 409 ORDER_ALREADY_CANCELLED，豁免卡不消耗", async () => {
    casRows = [];
    const res = (await POST(req(), user, params)) as { status: number; json: () => Promise<{ error?: string }> };
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("ORDER_ALREADY_CANCELLED");
    expect(consumeMock).not.toHaveBeenCalled();
  });

  it("第2-1A刀：同家庭 payer_admin 可代发单方取消（走原 CAS 成功 200）", async () => {
    casRows = [{ id: "d1" }];
    const res = (await POST(req(), { id: "payer1" }, params)) as { status: number; json: () => Promise<{ success?: boolean }> };
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
  });

  it("第2-1A刀：家庭户主 owner 可代取消", async () => {
    casRows = [{ id: "d1" }];
    const res = (await POST(req(), { id: "owner1" }, params)) as { status: number };
    expect(res.status).toBe(200);
  });

  it("第2-1A刀：无关第三方仍 403 仅发单方可取消", async () => {
    casRows = [{ id: "d1" }];
    const res = (await POST(req(), { id: "stranger1" }, params)) as { status: number; json: () => Promise<{ error?: string }> };
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("仅发单方可取消");
  });
});
