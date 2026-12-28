/**
 * 第 2 刀代付资格预读考卷：同家庭户主 eligible=true；陌生人/协同人 false；本人 SELF_PAY；合同不存在 404。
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

type Row = Record<string, unknown>;
let contractRow: Row | null;
let groupMembers: Row[] = [];

function filteredBuilder(rows: Row[]) {
  const filters: Array<{ col: string; val: unknown }> = [];
  const filtered = () => rows.filter((r) => filters.every((f) => r[f.col] === f.val));
  const b: Record<string, unknown> = {
    select: () => b,
    eq: (c: string, v: unknown) => { filters.push({ col: c, val: v }); return b; },
    maybeSingle: async () => ({ data: filtered()[0] ?? null, error: null }),
    single: async () => ({ data: filtered()[0] ?? null, error: null }),
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve({ data: filtered(), error: null }).then(res, rej),
  };
  return b;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      if (table === "contracts") return filteredBuilder(contractRow ? [contractRow] : []);
      if (table === "group_members") return filteredBuilder(groupMembers);
      if (table === "account_groups") return filteredBuilder([{ id: "g1", owner_user_id: "child-1" }]);
      throw new Error(`unexpected table ${table}`);
    },
  }),
}));

const { GET } = await import("./route");

function makeReq(user: string | null = "child-1"): Request {
  const headers: Record<string, string> = {};
  if (user) headers["x-test-user"] = user;
  return new Request("http://localhost:3000/api/contracts/c-1/proxy-pay", { method: "GET", headers });
}
const ctx = { params: Promise.resolve({ id: "c-1" }) };

beforeEach(() => {
  contractRow = { id: "c-1", customer_id: "elder-1", account_group_id: "g1", fund_status: "PENDING_HELD", negotiation_status: "DRAFT", amount: 320 };
  groupMembers = [
    { group_id: "g1", user_id: "elder-1", member_role: "elder_member" },
    { group_id: "g1", user_id: "child-1", member_role: "payer_admin" },
    { group_id: "g1", user_id: "sib-1", member_role: "co_manager" },
  ];
});

describe("GET /api/contracts/[id]/proxy-pay", () => {
  it("同家庭 payer_admin → eligible=true 且金额回合同额", async () => {
    const res = await GET(makeReq("child-1"), ctx);
    const j = (await res.json()) as { eligible: boolean; reason: string; amount: number };
    expect(res.status).toBe(200);
    expect(j.eligible).toBe(true);
    expect(j.amount).toBe(320);
  });
  it("协同人/陌生人 → eligible=false；本人 → SELF_PAY", async () => {
    const sib = (await (await GET(makeReq("sib-1"), ctx)).json()) as { eligible: boolean };
    expect(sib.eligible).toBe(false);
    const stranger = (await (await GET(makeReq("ghost-1"), ctx)).json()) as { eligible: boolean };
    expect(stranger.eligible).toBe(false);
    const self = (await (await GET(makeReq("elder-1"), ctx)).json()) as { eligible: boolean; reason: string };
    expect(self.eligible).toBe(false);
    expect(self.reason).toBe("SELF_PAY");
  });
  it("已托管 → NOT_PAYABLE 不可代付；合同不存在 → 404", async () => {
    contractRow = { ...(contractRow as Row), fund_status: "HELD" };
    const held = (await (await GET(makeReq("child-1"), ctx)).json()) as { eligible: boolean; reason: string };
    expect(held.eligible).toBe(false);
    expect(held.reason).toBe("NOT_PAYABLE");
    contractRow = null;
    const res = await GET(makeReq("child-1"), ctx);
    expect(res.status).toBe(404);
  });
});
