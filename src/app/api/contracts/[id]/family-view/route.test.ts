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
  id: "ct1", customer_id: "cust1", provider_id: "prov1", demand_id: "d1",
  amount: 200, fund_status: "HELD", negotiation_status: "AGREED",
  paused_at: null, service_stage: 2, account_group_id: "fam1",
  terms: JSON.stringify({
    title: "幸福家园3栋502室保洁",
    exactAddress: "幸福家园3栋502",
    phone: "13800138000",
    eldercareArrivalHealth: {
      confirmed: true, confirmedAt: "2026-12-20T09:00:00Z", by: "prov1",
      photoUrl: "https://example.com/a.jpg", secretNote: "不应出现",
    },
  }),
};
vi.mock("@/lib/trust/public-profile", () => ({
  loadPublicTrustProfile: async () => ({
    displayName: "张**",
    verified: true,
    verifiedLabel: "实名已核验（平台全要素核验通过）",
  }),
}));

const demandRow = { id: "d1", status: "ARRIVED", title: "幸福家园3栋502保洁", account_group_id: "fam1", arrival_code: "4321" };
const groupMembers = [
  { user_id: "cust1", member_role: "elder_member" },
  { user_id: "payer1", member_role: "payer_admin" },
  { user_id: "owner1", member_role: "payer_admin" },
  { user_id: "other1", member_role: "co_manager" },
];
const addendumRows = [
  { id: "a1", total_extra_yuan: 50, status: "pending", created_at: "2026-12-20T10:00:00Z" },
  { id: "a2", total_extra_yuan: 30, status: "accepted_unpaid", created_at: "2026-12-20T11:00:00Z" },
];
const evidenceRows = [
  {
    event_type: "arrival_health_ack",
    payload: { contract_id: "ct1", demand_id: "d1", ack_by: "payer1", ack_role: "payer_admin" },
    created_at: "2026-12-20T09:30:00Z", captured_by: "payer1",
  },
  {
    event_type: "safety_briefing",
    payload: {
      contract_id: "ct1", demand_id: "d1", author_id: "prov1",
      summary_text: "现场已整理", polished_text: "今日简报正文",
      fall_risks: ["地毯门槛易滑"], ai_polished: true, proof_count: 2,
      photo_url: "https://secret.example/photo.jpg", phone: "13800138000",
    },
    created_at: "2026-12-20T12:00:00Z", captured_by: "prov1",
  },
  {
    event_type: "pre_visit_confirm",
    payload: { contract_id: "ct1", demand_id: "d1", confirmed_by: "prov1", confirmed_at: "2026-12-20T08:00:00Z", ack_boundaries: true },
    created_at: "2026-12-20T08:00:00Z", captured_by: "prov1",
  },
];

function chain(table: string) {
  const filters: Array<[string, unknown]> = [];
  const rows =
    table === "group_members" ? groupMembers :
    table === "contract_addendums" ? addendumRows :
    table === "evidence_log"
      ? evidenceRows.filter((r) => {
          const f = filters.find(([col]) => col === "event_type");
          return !f || r.event_type === f[1];
        })
      : [];
  const single =
    table === "contracts" ? contractRow :
    table === "demands" ? demandRow :
    table === "account_groups" ? { owner_user_id: "owner1" } :
    table === "profiles" ? { role: "user" } : null;
  const c: Record<string, unknown> = {
    select: () => c,
    eq: (col: string, val: unknown) => { filters.push([col, val]); return c; },
    order: () => c,
    limit: () => c,
    maybeSingle: async () => ({ data: single, error: null }),
    single: async () => ({ data: single, error: null }),
    then: (res: (v: unknown) => void) => {
      const data =
        table === "evidence_log"
          ? evidenceRows.filter((r) => {
              const f = filters.find(([col]) => col === "event_type");
              return !f || r.event_type === f[1];
            })
          : rows;
      res({ data, error: null });
    },
  };
  return c;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (table: string) => chain(table) }),
}));

const { GET } = await import("./route");

function getReq() {
  return new Request("http://x/api/contracts/ct1/family-view");
}
const ctx = { params: Promise.resolve({ id: "ct1" }) };

beforeEach(() => { currentUser = null; });

describe("GET /api/contracts/[id]/family-view（第2-1A刀家属安全读口）", () => {
  it("未登录 → 401", async () => {
    const res = (await GET(getReq(), ctx)) as { status: number };
    expect(res.status).toBe(401);
  });

  it("无关第三方 → 403", async () => {
    currentUser = { id: "stranger1" };
    const res = (await GET(getReq(), ctx)) as { status: number };
    expect(res.status).toBe(403);
  });

  it("家庭普通成员 co_manager（非户主/代付）→ 403", async () => {
    currentUser = { id: "other1" };
    const res = (await GET(getReq(), ctx)) as { status: number };
    expect(res.status).toBe(403);
  });

  it("payer_admin → 200 白名单视图：进度/金额/健康/增项摘要，零聊天门牌手机泄漏", async () => {
    currentUser = { id: "payer1" };
    const res = (await GET(getReq(), ctx)) as { status: number; json: () => Promise<Record<string, unknown>> };
    expect(res.status).toBe(200);
    const body = await res.json();
    const view = body.view as {
      contract: { amount: number; fundStatus: string };
      demand: { status: string };
      eldercareArrivalHealth: { confirmedAt: string };
      arrivalHealthAck: { ack_by: string; ack_role: string } | null;
      canCancel: boolean; canRespondAddendum: boolean; viewerRole: string;
      addendums: { pending: unknown[]; acceptedUnpaid: unknown[] };
    };
    expect(view.contract.amount).toBe(200);
    expect(view.contract.fundStatus).toBe("HELD");
    expect(view.demand.status).toBe("ARRIVED");
    expect(view.eldercareArrivalHealth.confirmedAt).toBe("2026-12-20T09:00:00Z");
    expect(view.arrivalHealthAck?.ack_by).toBe("payer1");
    expect(view.canCancel).toBe(true);
    expect(view.canRespondAddendum).toBe(true);
    expect(view.viewerRole).toBe("payer_admin");
    expect(view.addendums.pending).toHaveLength(1);
    expect(view.addendums.acceptedUnpaid).toHaveLength(1);
    const briefing = (body.view as { safetyBriefing?: { polishedText?: string; fallRisks?: string[]; proofCount?: number } }).safetyBriefing;
    const v2 = body.view as { preVisitConfirmedAt?: string | null; digitalIdSummary?: { displayName?: string; verified?: boolean; contractShortCode?: string; arrivalCode?: string | null } | null };
    expect(v2.preVisitConfirmedAt).toBe("2026-12-20T08:00:00Z");
    expect(v2.digitalIdSummary?.displayName).toBe("张**");
    expect(v2.digitalIdSummary?.verified).toBe(true);
    expect(v2.digitalIdSummary?.contractShortCode).toBe("ct1");
    expect(v2.digitalIdSummary?.arrivalCode).toBe("4321");
    expect(briefing?.polishedText).toBe("今日简报正文");
    expect(briefing?.fallRisks).toEqual(["地毯门槛易滑"]);
    expect(briefing?.proofCount).toBe(2);
    const raw = JSON.stringify(body);
    expect(raw).not.toContain("幸福家园3栋502");
    expect(raw).not.toContain("13800138000");
    expect(raw).not.toContain("不应出现");
    expect(raw).not.toContain("私密聊天");
    expect(raw).not.toContain("exactAddress");
    expect(raw).not.toContain("secret.example");
  });

  it("户主 owner → 200 viewerRole=owner", async () => {
    currentUser = { id: "owner1" };
    const res = (await GET(getReq(), ctx)) as { status: number; json: () => Promise<{ view: { viewerRole: string } }> };
    expect(res.status).toBe(200);
    expect((await res.json()).view.viewerRole).toBe("owner");
  });

  it("买家本人 → 200 viewerRole=customer；服务方可读但不可代取消", async () => {
    currentUser = { id: "cust1" };
    const res = (await GET(getReq(), ctx)) as { status: number; json: () => Promise<{ view: { viewerRole: string; canCancel: boolean } }> };
    expect(res.status).toBe(200);
    const v = (await res.json()).view;
    expect(v.viewerRole).toBe("customer");
    expect(v.canCancel).toBe(true);

    currentUser = { id: "prov1" };
    const res2 = (await GET(getReq(), ctx)) as { status: number; json: () => Promise<{ view: { viewerRole: string; canCancel: boolean } }> };
    expect(res2.status).toBe(200);
    const v2 = (await res2.json()).view;
    expect(v2.viewerRole).toBe("provider");
    expect(v2.canCancel).toBe(false);
  });
});
