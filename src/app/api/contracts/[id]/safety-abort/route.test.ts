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

const pauseMock = vi.fn(async () => ({ paused: true }));
vi.mock("@/lib/remote/service", () => ({
  pauseOrResumeContract: (...a: unknown[]) => pauseMock(...(a as [])),
}));

type Row = Record<string, unknown>;
const seq: string[] = [];
const evidenceRows: Row[] = [];
const blockUpserts: Row[] = [];
const notificationInserts: Row[] = [];
let contractRow: Row = {
  id: "ct1", customer_id: "cust1", provider_id: "prov1", demand_id: "d1",
  fund_status: "HELD", paused_at: null, account_group_id: "fam1",
};
const groupMembers = [
  { group_id: "fam1", user_id: "cust1", member_role: "elder_member" },
  { group_id: "fam1", user_id: "payer1", member_role: "payer_admin" },
  { group_id: "fam1", user_id: "owner1", member_role: "payer_admin" },
];
const adminRows = [{ id: "admin1", role: "admin" }];

function chain(table: string) {
  const eqs: Array<[string, unknown]> = [];
  const matchVal = (r: Row, col: string): unknown => {
    if (col.startsWith("payload->>")) return (r.payload as Row | undefined)?.[col.slice("payload->>".length)];
    return r[col];
  };
  const filtered = (rows: Row[]) => rows.filter((r) => eqs.every(([c, v]) => matchVal(r, c) === v));
  const c: Record<string, unknown> = {
    select: () => c,
    eq: (col: string, val: unknown) => { eqs.push([col, val]); return c; },
    order: () => c,
    limit: () => c,
    maybeSingle: async () => {
      if (table === "contracts") return { data: contractRow, error: null };
      if (table === "demands") return { data: { account_group_id: "fam1" }, error: null };
      if (table === "account_groups") return { data: { owner_user_id: "owner1" }, error: null };
      return { data: null, error: null };
    },
    insert: (row: unknown) => {
      const list = (Array.isArray(row) ? row : [row]) as Row[];
      if (table === "evidence_log") { seq.push("evidence"); evidenceRows.push(...list); }
      if (table === "notifications") { seq.push("notifications"); notificationInserts.push(...list); }
      if (table === "credit_events") seq.push("credit");
      return Promise.resolve({ error: null });
    },
    upsert: (row: Row) => {
      if (table === "user_blocks") { seq.push("block"); blockUpserts.push(row); }
      return Promise.resolve({ error: null });
    },
    then: (res: (v: unknown) => void) => {
      const rows =
        table === "group_members" ? filtered(groupMembers) :
        table === "profiles" ? filtered(adminRows) : [];
      res({ data: rows, error: null });
    },
  };
  return c;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (t: string) => chain(t) }),
}));

const { POST } = await import("./route");

function req(body: Record<string, unknown>) {
  return new Request("http://x/api/contracts/ct1/safety-abort", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const ctx = { params: Promise.resolve({ id: "ct1" }) };

beforeEach(() => {
  currentUser = null;
  seq.length = 0;
  evidenceRows.length = 0;
  blockUpserts.length = 0;
  notificationInserts.length = 0;
  pauseMock.mockClear();
  pauseMock.mockImplementation(async () => { seq.push("pause"); return { paused: true }; });
  contractRow = {
    id: "ct1", customer_id: "cust1", provider_id: "prov1", demand_id: "d1",
    fund_status: "HELD", paused_at: null, account_group_id: "fam1",
  };
});

describe("POST safety-abort（第2-4B刀）", () => {
  it("未登录 401；非服务方 403；说明过短/类别非法 400", async () => {
    expect(((await POST(req({ category: "harassment_threat", reason: "对方威胁我人身安全需要撤离" }), ctx)) as { status: number }).status).toBe(401);

    currentUser = { id: "cust1" };
    expect(((await POST(req({ category: "harassment_threat", reason: "对方威胁我人身安全需要撤离" }), ctx)) as { status: number }).status).toBe(403);

    currentUser = { id: "prov1" };
    expect(((await POST(req({ category: "harassment_threat", reason: "短" }), ctx)) as { status: number }).status).toBe(400);
    expect(((await POST(req({ category: "nope", reason: "对方威胁我人身安全需要撤离" }), ctx)) as { status: number }).status).toBe(400);
    expect(evidenceRows).toHaveLength(0);
  });

  it("顺序：evidence(order_id=null,PII掩码) → HELD冻结 → 双向拉黑 → 通知去重，零扣分", async () => {
    currentUser = { id: "prov1" };
    const res = (await POST(req({
      category: "harassment_threat",
      reason: "买家出言威胁并堵门，我的电话是13800138000请平台核查",
      evidenceText: "现场录音可证明威胁言论，联系电话13800138000",
    }), ctx)) as { status: number; json: () => Promise<{ ok: boolean; paused: boolean }> };
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.ok).toBe(true);
    expect(j.paused).toBe(true);
    expect(pauseMock).toHaveBeenCalledTimes(1);
    expect(seq[0]).toBe("evidence");
    expect(seq[1]).toBe("pause");
    // pause 在 mock 中以独立记录验证顺序梗概：evidence 必在 blocks/notifications 之前
    expect(seq.indexOf("evidence")).toBeLessThan(seq.indexOf("block"));
    expect(seq.indexOf("block")).toBeLessThan(seq.indexOf("notifications"));
    expect(seq).not.toContain("credit");

    expect(evidenceRows).toHaveLength(1);
    const ev = evidenceRows[0];
    expect(ev.event_type).toBe("safety_abort");
    expect(ev.order_id).toBeNull();
    const payload = ev.payload as Record<string, unknown>;
    expect(payload.contract_id).toBe("ct1");
    expect(payload.provider_id).toBe("prov1");
    expect(payload.buyer_id).toBe("cust1");
    expect(payload.category).toBe("harassment_threat");
    expect(String(payload.reason)).not.toContain("13800138000");
    expect(String(payload.evidence_text)).not.toContain("13800138000");

    expect(blockUpserts).toHaveLength(2);
    expect(blockUpserts).toEqual(expect.arrayContaining([
      { blocker_id: "prov1", blocked_id: "cust1" },
      { blocker_id: "cust1", blocked_id: "prov1" },
    ]));

    const ids = notificationInserts.map((n) => n.user_id).sort();
    expect(ids).toEqual(["admin1", "cust1", "owner1", "payer1"]);
    expect(String(notificationInserts[0].content)).toContain("不扣除服务方信用分");
    expect(notificationInserts[0].link_url).toBe("/workspace/contracts/ct1");
  });

  it("已暂停合同：跳过冻结幂等不崩，仍完成留痕与隔离", async () => {
    currentUser = { id: "prov1" };
    contractRow = { ...contractRow, paused_at: "2026-12-20T00:00:00.000Z" };
    const res = (await POST(req({ category: "pet_danger", reason: "家中大型犬未牵绳扑向我" }), ctx)) as { status: number };
    expect(res.status).toBe(200);
    expect(pauseMock).not.toHaveBeenCalled();
    expect(evidenceRows).toHaveLength(1);
    expect(blockUpserts).toHaveLength(2);
  });
});
