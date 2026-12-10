/**
 * 3B Task4 付款考卷：金额只认合同库（伪造 amount 被忽略）、DRAFT 自动锁定后托管、
 * 微调待确认禁止付款、过期合同禁止付款、mock 台账真实写入。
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

interface Row { [k: string]: unknown }
let contractRow: Row | null;
let contractUpdates: Row[] = [];
let paymentInserts: Row[] = [];

function chainBuilder(final: { data: unknown; error?: unknown }) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "limit", "delete"]) {
    b[m] = vi.fn(() => b);
  }
  b.single = vi.fn(async () => final);
  b.maybeSingle = vi.fn(async () => final);
  b.insert = vi.fn(async () => ({ error: null }));
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
    Promise.resolve(final).then(res, rej);
  return b;
}

const svcFrom = vi.fn((table: string) => {
  if (table === "contracts") {
    return {
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: contractRow, error: null }), single: async () => ({ data: contractRow, error: null }) }) }),
      update: (row: Row) => {
        contractUpdates.push(row);
        return chainBuilder({ data: [{ id: "c-1" }] });
      },
    };
  }
  if (table === "payments") {
    return {
      insert: async (row: Row) => {
        paymentInserts.push(row);
        return { error: null };
      },
    };
  }
  if (table === "notifications" || table === "contract_events" || table === "evidence_log") {
    return chainBuilder({ data: [{ id: "e-1", hash: "h" }], error: null });
  }
  if (table === "demands") {
    return chainBuilder({ data: null, error: null });
  }
  throw new Error(`unexpected table ${table}`);
});
vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: svcFrom }),
  getSupabase: () => ({ from: svcFrom }),
}));

const { POST } = await import("./route");

const FUTURE = new Date(Date.now() + 86_400_000).toISOString();
function baseContract(overrides: Record<string, unknown> = {}): Row {
  return {
    id: "c-1",
    customer_id: "cust-1",
    provider_id: "prov-1",
    demand_id: null,
    fund_status: "PENDING_HELD",
    negotiation_status: "DRAFT",
    amount: 200,
    terms: JSON.stringify({ amountYuan: 200, arbitrationAgreement: false }),
    payment_deadline: FUTURE,
    ...overrides,
  };
}

function makeReq(body: unknown, user: string | null = "cust-1"): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  return new Request("http://localhost:3000/api/payment/create", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  contractUpdates = [];
  paymentInserts = [];
  contractRow = baseContract();
});

describe("POST /api/payment/create · 3B 全款托管", () => {
  it("正向：DRAFT 自动锁定 + 伪造 amount 被忽略（按合同 200 落台账）+ HELD", async () => {
    const res = await POST(makeReq({ contractId: "c-1", channel: "mock", amount: 1 }));
    const json = (await res.json()) as { success: boolean; channel: string };
    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(paymentInserts).toHaveLength(1);
    expect(paymentInserts[0].amount).toBe(200);
    expect(paymentInserts[0].status).toBe("SUCCEEDED");
    expect(paymentInserts[0].contract_id).toBe("c-1");
    const held = contractUpdates.find((u) => u.fund_status === "HELD");
    const locked = contractUpdates.find((u) => u.negotiation_status === "LOCKED");
    expect(held).toBeDefined();
    expect(locked).toBeDefined();
  });

  it("负向：非需求方 → 403；无登录 → 401", async () => {
    const r1 = await POST(makeReq({ contractId: "c-1", channel: "mock" }, "prov-1"));
    expect(r1.status).toBe(403);
    const r2 = await POST(makeReq({ contractId: "c-1", channel: "mock" }, null));
    expect(r2.status).toBe(401);
    expect(paymentInserts).toHaveLength(0);
  });

  it("负向：微调待确认 → 409 NEGOTIATION_PENDING 不落台账", async () => {
    contractRow = baseContract({ negotiation_status: "PENDING_COUNTERPARTY_CONFIRM", negotiation_round: 1 });
    const res = await POST(makeReq({ contractId: "c-1", channel: "mock" }));
    const json = (await res.json()) as { error: string };
    expect(res.status).toBe(409);
    expect(json.error).toBe("NEGOTIATION_PENDING");
    expect(paymentInserts).toHaveLength(0);
  });

  it("负向：已过期合同 → 409 CONTRACT_EXPIRED", async () => {
    contractRow = baseContract({ payment_deadline: new Date(Date.now() - 1000).toISOString() });
    const res = await POST(makeReq({ contractId: "c-1", channel: "mock" }));
    const json = (await res.json()) as { error: string };
    expect(res.status).toBe(409);
    expect(json.error).toBe("CONTRACT_EXPIRED");
    expect(paymentInserts).toHaveLength(0);
  });

  it("负向：合同不存在 → 404（禁止凭空造单）", async () => {
    contractRow = null;
    const res = await POST(makeReq({ contractId: "ghost", channel: "mock" }));
    expect(res.status).toBe(404);
  });
});
