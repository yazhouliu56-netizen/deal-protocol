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
  verifyWebhook: vi.fn(async () => ({ success: true })),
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
const rpcMock = vi.fn(async () => ({
  data: { confirmed: true, already_confirmed: false, reason: "ok", contract_id: "c-add", total_cents: 20000, new_contract_amount_cents: 30000 },
  error: null,
}));

function builder(rows: Row[]) {
  const eqs: Array<[string, unknown]> = [];
  const filtered = () => rows.filter((r) => eqs.every(([c, v]) => r[c] === v));
  const b: Record<string, unknown> = {
    select: () => b,
    eq: (c: string, v: unknown) => { eqs.push([c, v]); return b; },
    in: () => b,
    order: () => b,
    limit: () => b,
    insert: () => b,
    update: () => b,
    maybeSingle: async () => ({ data: filtered()[0] ?? null, error: null }),
    single: async () => ({ data: filtered()[0] ?? null, error: null }),
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve({ data: filtered(), error: null }).then(res, rej),
  };
  return b;
}

const svc = {
  from: (table: string) => {
    if (table === "contracts") return builder([contractRow]);
    if (table === "payments") return builder(paymentsRows);
    if (table === "notifications" || table === "contract_events" || table === "contract_messages" || table === "split_records") return builder([]);
    throw new Error(`unexpected table ${table}`);
  },
  rpc: rpcMock,
};
vi.mock("@/lib/supabase-client", () => ({ getServiceClient: () => svc }));

const { POST } = await import("./route");

const XML = `<xml><result_code><![CDATA[SUCCESS]]></result_code><out_trade_no><![CDATA[c-add]]></out_trade_no><transaction_id><![CDATA[wx_trade_1]]></transaction_id><total_fee><![CDATA[20000]]></total_fee></xml>`;

beforeEach(() => {
  paymentsRows = [{
    id: "pay1", contract_id: "c-add", amount: 200, status: "PENDING",
    addendum_id: "ad-1", provider_payment_id: "wx_trade_1", channel: "wechat",
  }];
  rpcMock.mockClear();
  mockProvider.verifyWebhook.mockClear();
});

describe("POST /api/webhooks/wechat · 第2B增项回调", () => {
  it("PENDING增项行不被duplicate吞掉：走统一确认并以XML SUCCESS应答", async () => {
    const res = await POST(new Request("http://localhost:3000/api/webhooks/wechat", {
      method: "POST",
      headers: { "content-type": "application/xml" },
      body: XML,
    }));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("SUCCESS");
    expect(rpcMock).toHaveBeenCalledWith("confirm_addendum_paid_once", expect.objectContaining({
      p_addendum_id: "ad-1", p_payment_id: "pay1", p_channel: "wechat", p_paid_cents: 20000,
    }));
  });
});
