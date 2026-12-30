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
let notificationInserts: Row[] = [];
let contractEventInserts: Row[] = [];
let groupMembers: Row[] = [];
let groupRow: Row | null = { id: "g1", owner_user_id: "child-1" };
let addendumRows: Row[] = [];
let paymentSeq = 0;

/** confirm_addendum_paid_once 内存模拟：校验分金额、翻台账、库内值增额、幂等已付。 */
const rpcMock = vi.fn(async (fn: string, args: Record<string, unknown>) => {
  if (fn !== "confirm_addendum_paid_once") {
    return { data: null, error: { code: "PGRST202", message: `${fn} not found` } };
  }
  const add = addendumRows.find((r) => r.id === args.p_addendum_id);
  if (!add) return { data: { confirmed: false, already_confirmed: false, reason: "addendum_not_found", contract_id: null, total_cents: 0, new_contract_amount_cents: 0 }, error: null };
  const totalCents = Math.round(Number(add.total_extra_yuan ?? 0) * 100);
  if (add.status === "accepted_paid") {
    return { data: { confirmed: true, already_confirmed: true, reason: "already_confirmed", contract_id: add.contract_id, total_cents: totalCents, new_contract_amount_cents: Math.round(Number(contractRow?.amount ?? 0) * 100) }, error: null };
  }
  if (add.status !== "accepted_unpaid") {
    return { data: { confirmed: false, already_confirmed: false, reason: "unexpected_status", contract_id: add.contract_id, total_cents: totalCents, new_contract_amount_cents: 0 }, error: null };
  }
  if (args.p_paid_cents != null && Number(args.p_paid_cents) !== totalCents) {
    return { data: { confirmed: false, already_confirmed: false, reason: "amount_mismatch", contract_id: add.contract_id, total_cents: totalCents, new_contract_amount_cents: 0 }, error: null };
  }
  const payment = paymentInserts.find((p) => p.id === args.p_payment_id);
  if (args.p_payment_id && !payment) {
    return { data: { confirmed: false, already_confirmed: false, reason: "payment_not_found", contract_id: add.contract_id, total_cents: totalCents, new_contract_amount_cents: 0 }, error: null };
  }
  if (payment) {
    payment.status = "SUCCEEDED";
    payment.addendum_id = add.id;
    if (args.p_provider_payment_id) payment.provider_payment_id = args.p_provider_payment_id;
  }
  add.status = "accepted_paid";
  if (contractRow) contractRow.amount = Math.round((Number(contractRow.amount ?? 0) + Number(add.total_extra_yuan ?? 0)) * 100) / 100;
  return { data: { confirmed: true, already_confirmed: false, reason: "ok", contract_id: add.contract_id, total_cents: totalCents, new_contract_amount_cents: Math.round(Number(contractRow?.amount ?? 0) * 100) }, error: null };
});

/** payments 台账 builder：insert 可 select().maybeSingle() 取行；update 按 eq 过滤回填。 */
function paymentsBuilder() {
  let mode = "select";
  let payload: Row | null = null;
  let patch: Row | null = null;
  let inserted: Row | null = null;
  const eqs: Array<[string, unknown]> = [];
  const doInsert = () => {
    if (!inserted && payload) {
      inserted = { id: `pay-${++paymentSeq}`, ...payload };
      paymentInserts.push(inserted);
    }
    return inserted;
  };
  const b: Record<string, unknown> = {
    select: () => b,
    eq: (c: string, v: unknown) => { eqs.push([c, v]); return b; },
    in: () => b,
    order: () => b,
    limit: () => b,
    insert: (row: Row) => { mode = "insert"; payload = row; return b; },
    update: (p: Row) => { mode = "update"; patch = p; return b; },
    maybeSingle: async () => {
      if (mode === "insert") return { data: doInsert(), error: null };
      return { data: paymentInserts.find((r) => eqs.every(([c, v]) => r[c] === v)) ?? null, error: null };
    },
    single: async () => ({ data: doInsert(), error: null }),
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
      if (mode === "insert") {
        const row = doInsert();
        return Promise.resolve({ data: row ? [row] : [], error: null }).then(res, rej);
      }
      if (mode === "update") {
        for (const r of paymentInserts) {
          if (eqs.every(([c, v]) => r[c] === v)) Object.assign(r, patch ?? {});
        }
        return Promise.resolve({ data: [], error: null }).then(res, rej);
      }
      return Promise.resolve({ data: [...paymentInserts], error: null }).then(res, rej);
    },
  };
  return b;
}

/** 过滤感知小表打桩（eq 真过滤，支撑同家庭/跨家庭判定）。 */
function filteredBuilder(rows: Row[], capture?: Row[]) {
  const filters: Array<{ col: string; val: unknown }> = [];
  let payload: Row | Row[] | null = null;
  let mode = "select";
  const filtered = () => rows.filter((r) => filters.every((f) => r[f.col] === f.val));
  const b: Record<string, unknown> = {
    select: () => b,
    eq: (c: string, v: unknown) => { filters.push({ col: c, val: v }); return b; },
    in: () => b,
    order: () => b,
    limit: () => b,
    insert: (row: Row | Row[]) => { mode = "insert"; payload = row; return b; },
    update: () => b,
    delete: () => b,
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
  if (table === "payments") return paymentsBuilder();
  if (table === "contract_addendums") return filteredBuilder(addendumRows);
  if (table === "group_members") return filteredBuilder(groupMembers);
  if (table === "account_groups") return filteredBuilder(groupRow ? [groupRow] : []);
  if (table === "notifications") return filteredBuilder([], notificationInserts);
  if (table === "contract_events") return filteredBuilder([], contractEventInserts);
  if (table === "evidence_log") {
    return chainBuilder({ data: [{ id: "e-1", hash: "h" }], error: null });
  }
  if (table === "demands") {
    return chainBuilder({ data: null, error: null });
  }
  throw new Error(`unexpected table ${table}`);
});
vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: svcFrom, rpc: rpcMock }),
  getSupabase: () => ({ from: svcFrom, rpc: rpcMock }),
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
  notificationInserts = [];
  contractEventInserts = [];
  groupMembers = [];
  addendumRows = [];
  paymentSeq = 0;
  rpcMock.mockClear();
  groupRow = { id: "g1", owner_user_id: "child-1" };
  contractRow = baseContract();
});

const FAMILY_MEMBERS: Row[] = [
  { group_id: "g1", user_id: "elder-1", member_role: "elder_member" },
  { group_id: "g1", user_id: "child-1", member_role: "payer_admin" },
  { group_id: "g1", user_id: "sib-1", member_role: "co_manager" },
  { group_id: "g2", user_id: "outsider-1", member_role: "payer_admin" },
];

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

  it("第2刀代付正向：同家庭 payer_admin 代理托管（金额仍合同额）+ 审计 paidBy + 长辈代付通知", async () => {
    groupMembers = FAMILY_MEMBERS;
    contractRow = baseContract({ customer_id: "elder-1", account_group_id: "g1", amount: 320 });
    const res = await POST(makeReq({ contractId: "c-1", channel: "mock", amount: 1 }, "child-1"));
    const json = (await res.json()) as { success: boolean; proxyPaid?: boolean };
    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.proxyPaid).toBe(true);
    expect(paymentInserts).toHaveLength(1);
    expect(paymentInserts[0].amount).toBe(320);
    const heldEvent = contractEventInserts.find((e) => e.action === "PAYMENT_ESCROW_HELD");
    expect(String(heldEvent?.metadata ?? "")).toContain('"paidBy":"child-1"');
    expect(String(heldEvent?.metadata ?? "")).toContain('"proxyPaid":true');
    const elderNote = notificationInserts.find((n) => n.user_id === "elder-1");
    expect(String(elderNote?.title ?? "")).toContain("家人已代付完成");
    expect(String(elderNote?.metadata ?? "")).not.toBe("");
  });

  it("第2刀代付负向：陌生人/跨家庭/协同人/已离组 → 403 且零台账", async () => {
    groupMembers = FAMILY_MEMBERS;
    contractRow = baseContract({ customer_id: "elder-1", account_group_id: "g1" });
    for (const actor of ["stranger-1", "outsider-1", "sib-1", "left-1"]) {
      const res = await POST(makeReq({ contractId: "c-1", channel: "mock" }, actor));
      const json = (await res.json()) as { code?: string };
      expect(res.status).toBe(403);
      expect(json.code).toBe("HOUSEHOLD_PROXY_PAY_DENIED");
    }
    expect(paymentInserts).toHaveLength(0);
  });

  it("第2B增项本人：绕开HELD早退、强制增项额200（伪造amount/券忽略）、mock统一确认增额到400", async () => {
    contractRow = baseContract({ fund_status: "HELD", negotiation_status: "LOCKED" });
    addendumRows = [{ id: "ad1", contract_id: "c-1", status: "accepted_unpaid", total_extra_yuan: 200 }];
    const res = await POST(makeReq({ contractId: "c-1", addendumId: "ad1", channel: "mock", amount: 1, voucherId: "v-1" }));
    const json = (await res.json()) as { success: boolean; addendumStatus?: string; newContractAmountYuan?: number };
    expect(res.status).toBe(200);
    expect(json.addendumStatus).toBe("accepted_paid");
    expect(json.newContractAmountYuan).toBe(400);
    expect(rpcMock).toHaveBeenCalledWith("confirm_addendum_paid_once", expect.objectContaining({
      p_addendum_id: "ad1", p_paid_cents: 20000, p_channel: "mock",
    }));
    expect(paymentInserts).toHaveLength(1);
    expect(paymentInserts[0]).toMatchObject({ amount: 200, status: "SUCCEEDED", addendum_id: "ad1", contract_id: "c-1" });
    expect(contractRow?.amount).toBe(400);
    expect(contractUpdates.some((u) => "platform_subsidy_yuan" in u)).toBe(false);
    expect(addendumRows[0].status).toBe("accepted_paid");
  });

  it("第2B增项未同意/已拒绝：409 ADDENDUM_NOT_PAYABLE 零台账", async () => {
    contractRow = baseContract({ fund_status: "HELD", negotiation_status: "LOCKED" });
    addendumRows = [{ id: "ad1", contract_id: "c-1", status: "pending", total_extra_yuan: 200 }];
    const res = await POST(makeReq({ contractId: "c-1", addendumId: "ad1", channel: "mock" }));
    const json = (await res.json()) as { code?: string };
    expect(res.status).toBe(409);
    expect(json.code).toBe("ADDENDUM_NOT_PAYABLE");
    expect(paymentInserts).toHaveLength(0);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("第2B增项家庭代付：同家庭payer_admin可代付HELD增项并通知长辈", async () => {
    groupMembers = FAMILY_MEMBERS;
    contractRow = baseContract({ customer_id: "elder-1", account_group_id: "g1", fund_status: "HELD", negotiation_status: "LOCKED", amount: 100 });
    addendumRows = [{ id: "ad1", contract_id: "c-1", status: "accepted_unpaid", total_extra_yuan: 50 }];
    const res = await POST(makeReq({ contractId: "c-1", addendumId: "ad1", channel: "mock" }, "child-1"));
    const json = (await res.json()) as { success: boolean; proxyPaid?: boolean; newContractAmountYuan?: number };
    expect(res.status).toBe(200);
    expect(json.proxyPaid).toBe(true);
    expect(json.newContractAmountYuan).toBe(150);
    expect(paymentInserts).toHaveLength(1);
    expect(paymentInserts[0]).toMatchObject({ amount: 50, addendum_id: "ad1", status: "SUCCEEDED" });
    const elderNote = notificationInserts.find((n) => n.user_id === "elder-1");
    expect(String(elderNote?.title ?? "")).toContain("下单人已确认补充费用");
    expect(String(elderNote?.content ?? "")).toContain("家人已帮您补足补充费用");
    const audit = contractEventInserts.find((e) => e.action === "PAYMENT_PROXY_AUTHORIZED");
    expect(String(audit?.metadata ?? "")).toContain('"addendumId":"ad1"');
  });

  it("第2B增项代付负向：陌生人 → 403 零台账不调确认", async () => {
    groupMembers = FAMILY_MEMBERS;
    contractRow = baseContract({ customer_id: "elder-1", account_group_id: "g1", fund_status: "HELD", negotiation_status: "LOCKED" });
    addendumRows = [{ id: "ad1", contract_id: "c-1", status: "accepted_unpaid", total_extra_yuan: 200 }];
    const res = await POST(makeReq({ contractId: "c-1", addendumId: "ad1", channel: "mock" }, "stranger-1"));
    expect(res.status).toBe(403);
    expect(paymentInserts).toHaveLength(0);
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it("第2刀代付负向：已托管（HELD）不可重复代付 → 409 零台账；无家庭归因 → 403", async () => {
    groupMembers = FAMILY_MEMBERS;
    contractRow = baseContract({ customer_id: "elder-1", account_group_id: "g1", fund_status: "HELD", negotiation_status: "LOCKED" });
    const r1 = await POST(makeReq({ contractId: "c-1", channel: "mock" }, "child-1"));
    const j1 = (await r1.json()) as { code?: string };
    expect(r1.status).toBe(409);
    expect(j1.code).toBe("HOUSEHOLD_PROXY_PAY_NOT_PAYABLE");
    contractRow = baseContract({ customer_id: "elder-1", account_group_id: null });
    const r2 = await POST(makeReq({ contractId: "c-1", channel: "mock" }, "child-1"));
    expect(r2.status).toBe(403);
    expect(paymentInserts).toHaveLength(0);
  });
});
