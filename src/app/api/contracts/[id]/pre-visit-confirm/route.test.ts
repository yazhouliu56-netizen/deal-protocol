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
        ? fn(req, currentUser, ctx ?? { params: Promise.resolve({ id: "ct123456789" }) })
        : ({ status: 401, json: async () => ({ error: "Unauthorized" }) } as never),
}));

vi.mock("@/lib/trust/public-profile", () => ({
  loadPublicTrustProfile: async () => ({
    displayName: "张**",
    verified: true,
    verifiedLabel: "实名已核验（平台全要素核验通过）",
  }),
}));

type Row = Record<string, unknown>;
const contractRow: Row = {
  id: "ct123456789", customer_id: "cust1", provider_id: "prov1", demand_id: "d1", account_group_id: "fam1",
  terms: JSON.stringify({ startsAt: "2026-12-21T09:00:00.000Z", durationMinutes: 120, householdTaboos: "忌油漆味；夜里不要开强光" }),
};
const demandRow: Row = {
  id: "d1", status: "ASSIGNED", timeslot_start: "2026-12-21T09:00:00.000Z", timeslot_end: "2026-12-21T11:00:00.000Z",
  arrival_code: "4321", account_group_id: "fam1", protocol_id: "p1",
};
const groupMembers = [
  { group_id: "fam1", user_id: "cust1", member_role: "elder_member" },
  { group_id: "fam1", user_id: "payer1", member_role: "payer_admin" },
  { group_id: "fam1", user_id: "owner1", member_role: "payer_admin" },
];
const evidenceRows: Row[] = [];
const notificationInserts: Row[] = [];

function chain(table: string) {
  const single =
    table === "contracts" ? contractRow :
    table === "demands" ? demandRow :
    table === "protocols" ? { category_fields: { bizParams: {} } } :
    table === "account_groups" ? { owner_user_id: "owner1" } :
    table === "profiles" ? { role: "user" } : null;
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
    then: (res: (v: unknown) => void) => {
      const rows =
        table === "evidence_log" ? evidenceRows.filter((r) => r.event_type === "pre_visit_confirm") :
        table === "group_members" ? groupMembers : [];
      res({ data: rows, error: null });
    },
  };
  return c;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (t: string) => chain(t) }),
}));

const { GET, POST } = await import("./route");

function req(method: "GET" | "POST" = "GET") {
  return new Request("http://x/api/contracts/ct123456789/pre-visit-confirm", { method });
}
const ctx = { params: Promise.resolve({ id: "ct123456789" }) };

beforeEach(() => {
  currentUser = null;
  evidenceRows.length = 0;
  notificationInserts.length = 0;
});

describe("GET pre-visit-confirm（第2-2B刀）", () => {
  it("未登录 401；无关第三方 403", async () => {
    expect(((await GET(req(), ctx)) as { status: number }).status).toBe(401);
    currentUser = { id: "stranger1" };
    expect(((await GET(req(), ctx)) as { status: number }).status).toBe(403);
  });

  it("payer_admin 200：预约时段/禁忌摘要/零PII工牌（短单号+核销码+实名态）齐且无真名全文", async () => {
    currentUser = { id: "payer1" };
    const res = (await GET(req(), ctx)) as {
      status: number;
      json: () => Promise<{
        preVisitConfirm: unknown;
        digitalId: { displayName: string; verified: boolean; contractShortCode: string; arrivalCode: string | null };
        appointment: { startAt: string | null; endAt: string | null };
        tabooSummary: string | null;
      }>;
    };
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.preVisitConfirm).toBeNull();
    expect(body.digitalId.displayName).toBe("张**");
    expect(body.digitalId.verified).toBe(true);
    expect(body.digitalId.contractShortCode).toBe("456789");
    expect(body.digitalId.arrivalCode).toBe("4321");
    expect(body.appointment.startAt).toContain("2026-12-21");
    expect(body.appointment.endAt).toContain("11:00");
    expect(body.tabooSummary).toContain("忌油漆味");
    const raw = JSON.stringify(body);
    expect(raw).not.toContain("13800138000");
    expect(raw).not.toContain("身份证");
  });
});

describe("POST pre-visit-confirm（第2-2B刀）", () => {
  it("非服务方 403 不落库", async () => {
    currentUser = { id: "cust1" };
    const res = (await POST(req("POST"), ctx)) as { status: number };
    expect(res.status).toBe(403);
    expect(evidenceRows).toHaveLength(0);
  });

  it("服务方确认：幂等落库 order_id=null + 通知买家与代付人去重排除本人", async () => {
    currentUser = { id: "prov1" };
    const res = (await POST(req("POST"), ctx)) as {
      status: number;
      json: () => Promise<{ ok: boolean; already?: boolean; preVisitConfirm: { ackBoundaries: boolean } }>;
    };
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.preVisitConfirm.ackBoundaries).toBe(true);
    expect(evidenceRows).toHaveLength(1);
    expect(evidenceRows[0].order_id).toBeNull();
    expect(evidenceRows[0].event_type).toBe("pre_visit_confirm");
    const payload = evidenceRows[0].payload as Record<string, unknown>;
    expect(payload.contract_id).toBe("ct123456789");
    expect(payload.ack_boundaries).toBe(true);
    const ids = notificationInserts.map((n) => n.user_id).sort();
    expect(ids).toEqual(["cust1", "owner1", "payer1"]);

    const again = (await POST(req("POST"), ctx)) as { status: number; json: () => Promise<{ already?: boolean }> };
    expect(again.status).toBe(200);
    expect((await again.json()).already).toBe(true);
    expect(evidenceRows).toHaveLength(1);
  });
});
