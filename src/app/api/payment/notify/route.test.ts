import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => {
  const NextResponse = Object.assign(
    function (body: unknown, init?: { status?: number }) {
      return { status: init?.status ?? 200, text: async () => String(body ?? ""), json: async () => body };
    },
    {
      json: (body: unknown, init?: { status?: number }) => ({
        status: init?.status ?? 200,
        json: async () => body,
        text: async () => JSON.stringify(body),
      }),
    },
  );
  return { NextResponse };
});

const mockProvider = {
  isConfigured: () => true,
  verifyWebhook: vi.fn(async () => ({ success: true, orderId: "c-add", tradeNo: "trade_add_1", amount: 200 })),
};
vi.mock("@/adapters/payment/registry", () => ({
  getPaymentRegistry: () => ({ get: () => mockProvider }),
}));
vi.mock("@/lib/contract/events", () => ({ addContractEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/event-bus", () => ({ emitEvent: vi.fn(async () => {}) }));

type Row = Record<string, unknown>;
const contractRow: Row = {
  id: "c-add", fund_status: "HELD", amount: 300, demand_id: null, customer_id: "cust1", provider_id: "prov1",
  terms: JSON.stringify({ title: "空调维修", amountYuan: 300 }),
};
let paymentsRows: Row[] = [];
let notificationInserts: Row[] = [];
let rpcImpl: (fn: string, args: Record<string, unknown>) => Promise<unknown> = async () => ({
  data: { confirmed: true, already_confirmed: false, reason: "ok", contract_id: "c-add", total_cents: 20000, new_contract_amount_cents: 30000 },
  error: null,
});
const rpcMock = vi.fn((fn: string, args: Record<string, unknown>) => rpcImpl(fn, args));

function builder(rows: Row[], capture?: Row[]) {
  const eqs: Array<[string, unknown]> = [];
  let mode = "select";
  let payload: Row | Row[] | null = null;
  const filtered = () => rows.filter((r) => eqs.every(([c, v]) => r[c] === v));
  const b: Record<string, unknown> = {
    select: () => b,
    eq: (c: string, v: unknown) => { eqs.push([c, v]); return b; },
    in: () => b,
    order: () => b,
    limit: () => b,
    insert: (row: Row | Row[]) => { mode = "insert"; payload = row; return b; },
    update: () => { mode = "update"; return b; },
    maybeSingle: async () => ({ data: filtered()[0] ?? null, error: null }),
    single: async () => ({ data: filtered()[0] ?? null, error: null }),
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
      if (mode === "insert" && capture) {
        for (const r of Array.isArray(payload) ? payload : [payload ?? {}]) capture.push(r as Row);
      }
      return Promise.resolve({ data: filtered(), error: null }).then(res, rej);
    },
  };
  return b;
}

const svc = {
  from: (table: string) => {
    if (table === "contracts") return builder([contractRow]);
    if (table === "payments") return builder(paymentsRows);
    if (table === "notifications") return builder([], notificationInserts);
    if (table === "contract_events") return builder([]);
    if (table === "contract_messages") return builder([]);
    throw new Error(`unexpected table ${table}`);
  },
  rpc: rpcMock,
};
vi.mock("@/lib/supabase-client", () => ({ getServiceClient: () => svc }));

const { POST } = await import("./route");

function makeReq() {
  return new Request("http://localhost:3000/api/payment/notify", {
    method: "POST",
    headers: { "x-payment-channel": "wechat", "content-type": "application/json" },
    body: JSON.stringify({}),
  });
}

beforeEach(() => {
  paymentsRows = [{
    id: "pay1", contract_id: "c-add", amount: 200, status: "PENDING",
    addendum_id: "ad-1", provider_payment_id: "trade_add_1", channel: "wechat",
  }];
  notificationInserts = [];
  rpcMock.mockClear();
  mockProvider.verifyWebhook.mockClear();
  rpcImpl = async () => ({
    data: { confirmed: true, already_confirmed: false, reason: "ok", contract_id: "c-add", total_cents: 20000, new_contract_amount_cents: 30000 },
    error: null,
  });
});

describe("POST /api/payment/notify · 第2B增项回调", () => {
  it("增项台账命中：绕开HELD早退走统一确认（金额200→合同额300口径）", async () => {
    const res = await POST(makeReq());
    const json = (await res.json()) as { code?: string };
    expect(res.status).toBe(200);
    expect(json.code).toBe("SUCCESS");
    expect(rpcMock).toHaveBeenCalledWith("confirm_addendum_paid_once", expect.objectContaining({
      p_addendum_id: "ad-1", p_payment_id: "pay1", p_channel: "wechat", p_paid_cents: 20000,
    }));
  });

  it("RPC 缺席：fail-closed 返回500 ADDENDUM_RPC_MISSING（不回落改额）", async () => {
    rpcImpl = async () => ({ data: null, error: { code: "PGRST202", message: "confirm_addendum_paid_once not found in schema cache" } });
    const res = await POST(makeReq());
    const json = (await res.json()) as { code?: string };
    expect(res.status).toBe(500);
    expect(json.code).toBe("ADDENDUM_RPC_MISSING");
  });

  it("无增项台账：主合同已HELD仍走既有Already settled早退（不调确认）", async () => {
    paymentsRows = [{
      id: "pay1", contract_id: "c-add", amount: 300, status: "SUCCEEDED",
      addendum_id: null, provider_payment_id: "trade_main", channel: "wechat",
    }];
    mockProvider.verifyWebhook.mockResolvedValueOnce({ success: true, orderId: "c-add", tradeNo: "trade_main", amount: 300 } as never);
    const res = await POST(makeReq());
    const json = (await res.json()) as { message?: string };
    expect(res.status).toBe(200);
    expect(json.message).toBe("Already settled");
    expect(rpcMock).not.toHaveBeenCalled();
  });
});
