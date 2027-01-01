import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

let currentUser: { id: string } | null = null;
vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }, ...a: unknown[]) => unknown) =>
    (req: Request, ctx?: unknown) =>
      currentUser
        ? fn(req, currentUser, ctx ?? { params: Promise.resolve({ id: "ct1" }) })
        : ({ status: 401, json: async () => ({ error: "Unauthorized" }) } as never),
}));

const contractRow = {
  id: "ct1", customer_id: "cust1", provider_id: "prov1", demand_id: "d1", account_group_id: "fam1",
};
const demandRow = { id: "d1", account_group_id: "fam1" };
const groupMembers = [
  { user_id: "cust1", member_role: "elder_member" },
  { user_id: "payer1", member_role: "payer_admin" },
  { user_id: "owner1", member_role: "payer_admin" },
];

type Row = Record<string, unknown>;
const evidenceRows: Row[] = [];
const notificationInserts: Row[] = [];

function chain(table: string) {
  const single =
    table === "contracts" ? contractRow :
    table === "demands" ? demandRow :
    table === "account_groups" ? { owner_user_id: "owner1" } : null;
  const rows = table === "group_members" ? groupMembers : table === "evidence_log" ? evidenceRows : [];
  const c: Record<string, unknown> = {
    select: () => c,
    eq: () => c,
    order: () => c,
    limit: () => c,
    maybeSingle: async () => ({ data: single, error: null }),
    single: async () => ({ data: single, error: null }),
    insert: (row: unknown) => {
      const list = (Array.isArray(row) ? row : [row]) as Row[];
      if (table === "evidence_log") evidenceRows.push(...list);
      if (table === "notifications") notificationInserts.push(...list);
      return Promise.resolve({ error: null });
    },
    then: (res: (v: unknown) => void) => res({ data: rows, error: null }),
  };
  return c;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (table: string) => chain(table) }),
}));

const { POST } = await import("./route");

function postReq() {
  return new Request("http://x/api/contracts/ct1/arrival-health-ack", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
}
const ctx = { params: Promise.resolve({ id: "ct1" }) };

beforeEach(() => {
  currentUser = null;
  evidenceRows.length = 0;
  notificationInserts.length = 0;
});

describe("POST /api/contracts/[id]/arrival-health-ack（第2-1A刀双向互认）", () => {
  it("未登录 → 401 不落库", async () => {
    const res = (await POST(postReq(), ctx)) as { status: number };
    expect(res.status).toBe(401);
    expect(evidenceRows).toHaveLength(0);
  });

  it("无关第三方与服务方 → 403 不落库", async () => {
    currentUser = { id: "stranger1" };
    const r1 = (await POST(postReq(), ctx)) as { status: number };
    expect(r1.status).toBe(403);
    currentUser = { id: "prov1" };
    const r2 = (await POST(postReq(), ctx)) as { status: number };
    expect(r2.status).toBe(403);
    expect(evidenceRows).toHaveLength(0);
  });

  it("买家确认 → 200 幂等落库 order_id=null 并通知服务方；重复确认不重复落库", async () => {
    currentUser = { id: "cust1" };
    const res = (await POST(postReq(), ctx)) as { status: number; json: () => Promise<{ ack: { ack_by: string; ack_role: string }; already?: boolean }> };
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.ack.ack_by).toBe("cust1");
    expect(j.ack.ack_role).toBe("customer");
    expect(evidenceRows).toHaveLength(1);
    const row = evidenceRows[0];
    expect(row.order_id).toBeNull();
    expect(row.event_type).toBe("arrival_health_ack");
    const payload = row.payload as Record<string, unknown>;
    expect(payload.contract_id).toBe("ct1");
    expect(payload.demand_id).toBe("d1");
    expect(payload.ack_by).toBe("cust1");
    expect(notificationInserts.some((n) => n.user_id === "prov1")).toBe(true);

    const again = (await POST(postReq(), ctx)) as { status: number; json: () => Promise<{ already?: boolean }> };
    expect(again.status).toBe(200);
    expect((await again.json()).already).toBe(true);
    expect(evidenceRows).toHaveLength(1);
  });

  it("payer_admin 确认 → 200 ack_role=payer_admin", async () => {
    currentUser = { id: "payer1" };
    const res = (await POST(postReq(), ctx)) as { status: number; json: () => Promise<{ ack: { ack_role: string } }> };
    expect(res.status).toBe(200);
    expect((await res.json()).ack.ack_role).toBe("payer_admin");
    expect(evidenceRows).toHaveLength(1);
  });
});
