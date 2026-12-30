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
  withAuth: (fn: unknown) => fn,
}));

const state = {
  updates: [] as Array<{ table: string; row: Record<string, unknown> }>,
  inserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
  withdrawal: null as Record<string, unknown> | null,
  claimed: false,
};

function builder(table: string) {
  const b: Record<string, unknown> = {};
  b.select = () => b;
  b.eq = () => b;
  b.single = async () => {
    if (table === "profiles") return { data: { role: "admin" }, error: null };
    if (table === "withdrawal_requests") return { data: state.withdrawal, error: state.withdrawal ? null : new Error("nf") };
    if (table === "provider_wallets") return { data: { balance: 100 }, error: null };
    return { data: null, error: null };
  };
  b.like = () => b;
  b.limit = () => b;
  b.maybeSingle = async () => {
    if (table === "provider_wallets") return { data: { id: "w-row", balance: 100 }, error: null };
    return { data: null, error: null };
  };
  b.update = (row: Record<string, unknown>) => {
    state.updates.push({ table, row });
    return b;
  };
  b.insert = (row: Record<string, unknown> | Record<string, unknown>[]) => {
    const rows = Array.isArray(row) ? row : [row];
    for (const r of rows) state.inserts.push({ table, row: r });
    return b;
  };
  b.then = (res: (v: unknown) => void, rej?: (e: unknown) => void) => {
    // CAS 抢占模拟：withdrawal_requests 的 update().select() 首裁决命中、再裁决 0 行
    if (table === "withdrawal_requests") {
      if (state.claimed) return Promise.resolve({ data: [], error: null }).then(res, rej);
      state.claimed = true;
      return Promise.resolve({ data: [{ id: "w1" }], error: null }).then(res, rej);
    }
    return Promise.resolve({ data: null, error: null }).then(res, rej);
  };
  return b;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (t: string) => builder(t) }),
}));

const { POST } = await import("./route");
const admin = { id: "admin-1" };

function req(body: Record<string, unknown>) {
  return new Request("http://x/api/admin/withdraw/review", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  state.updates = [];
  state.inserts = [];
  state.claimed = false;
  state.withdrawal = {
    id: "w1", provider_id: "p1", amount: 50, channel: "ALIPAY", status: "pending",
  };
});

describe("提现审核对账闭环（模块7）", () => {
  it("驳回无理由 → 400", async () => {
    const res = await POST(req({ requestId: "w1", action: "reject" }), admin);
    expect(res.status).toBe(400);
  });

  it("批准：流水号/备注落库 + 深链通知 + 手续费不进遗留 transactions", async () => {
    const res = await POST(req({ requestId: "w1", action: "approve", payoutRef: "ALIPAY-2026-001", payoutRemark: "已代付" }), admin);
    expect(res.status).toBe(200);
    const upd = state.updates.find((u) => u.table === "withdrawal_requests");
    expect(upd?.row).toMatchObject({ status: "approved", payout_ref: "ALIPAY-2026-001", payout_remark: "已代付" });
    expect(upd?.row.decided_by).toBe("admin-1");
    const notif = state.inserts.find((i) => i.table === "notifications");
    expect(notif?.row.link_url).toBe("/workspace/wallet");
    expect(String(notif?.row.content)).toContain("ALIPAY-2026-001");
    expect(state.inserts.some((i) => i.table === "transactions")).toBe(false);
    expect(state.inserts.some((i) => i.table === "wallet_logs" && i.row.type === "withdrawal_payout")).toBe(true);
  });

  it("批准无流水号 → 400（强制回填打款流水号）", async () => {
    const res = await POST(req({ requestId: "w1", action: "approve" }), admin);
    expect(res.status).toBe(400);
    expect(state.claimed).toBe(false);
  });

  it("并发双驳回：第二笔 409 且冻结款只退一次", async () => {
    const body = { requestId: "w1", action: "reject", rejectReason: "账号与实名不一致" };
    const first = await POST(req(body), admin);
    const second = await POST(req(body), admin);
    expect(first.status).toBe(200);
    expect(second.status).toBe(409);
    const refunds = state.inserts.filter((i) => i.table === "wallet_logs" && i.row.type === "withdrawal_refund");
    expect(refunds).toHaveLength(1);
  });

  it("驳回：理由落库 + 通知带理由与深链", async () => {
    const res = await POST(req({ requestId: "w1", action: "reject", rejectReason: "账号与实名不一致" }), admin);
    expect(res.status).toBe(200);
    const upd = state.updates.find((u) => u.table === "withdrawal_requests");
    expect(upd?.row).toMatchObject({ status: "rejected", reject_reason: "账号与实名不一致" });
    const notif = state.inserts.find((i) => i.table === "notifications");
    expect(notif?.row.link_url).toBe("/workspace/wallet");
    expect(String(notif?.row.content)).toContain("账号与实名不一致");
  });
});
