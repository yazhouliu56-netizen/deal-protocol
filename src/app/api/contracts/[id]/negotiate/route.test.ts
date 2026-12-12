/**
 * 3B Task3 协商考卷：微调生成 terms_diff + 一次上限 + 非修改方确认锁定 + 拒绝作废释放。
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
let capturedUpdate: Row | null;
let capturedNotifications: Row[] = [];
let demandReleased = false;

function builder(final: { data: unknown; error?: unknown }) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "order", "limit", "delete"]) {
    b[m] = vi.fn(() => b);
  }
  b.update = vi.fn((row: Row) => {
    capturedUpdate = row;
    return b;
  });
  b.insert = vi.fn((row: Row | Row[]) => {
    capturedNotifications.push(...(Array.isArray(row) ? row : [row]));
    return Promise.resolve({ error: null });
  });
  b.single = vi.fn(async () => final);
  b.maybeSingle = vi.fn(async () => final);
  b.then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
    Promise.resolve(final).then(res, rej);
  return b;
}

const svcFrom = vi.fn((table: string) => {
  if (table === "contracts") {
    return {
      select: () => ({
        eq: () => ({ single: async () => ({ data: contractRow, error: null }) }),
      }),
      update: (row: Row) => {
        capturedUpdate = row;
        const b = builder({ data: [{ id: "c-1" }] });
        return b;
      },
    };
  }
  if (table === "notifications") {
    return {
      insert: (row: Row | Row[]) => {
        capturedNotifications.push(...(Array.isArray(row) ? row : [row]));
        return Promise.resolve({ error: null });
      },
    };
  }
  if (table === "demands") {
    return {
      update: (_row: Row) => {
        demandReleased = true;
        return builder({ data: [{ id: "d-1" }] });
      },
    };
  }
  throw new Error(`unexpected table ${table}`);
});
vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: svcFrom }),
}));

const { POST: negotiatePOST } = await import("./route");
const { POST: confirmPOST } = await import("../confirm/route");

const FUTURE = new Date(Date.now() + 86_400_000).toISOString();
const TERMS = JSON.stringify({
  title: "保洁单",
  amountYuan: 200,
  startsAt: null,
  customNotes: null,
  stages: [
    { title: "上门", weightPct: 40, acceptance: "到场", amountYuan: 80 },
    { title: "交付", weightPct: 60, acceptance: "完成", amountYuan: 120 },
  ],
  arbitrationAgreement: false,
});

function draftContract(overrides: Record<string, unknown> = {}): Row {
  return {
    id: "c-1",
    demand_id: "d-1",
    customer_id: "cust-1",
    provider_id: "prov-1",
    fund_status: "PENDING_HELD",
    negotiation_status: "DRAFT",
    negotiation_round: 0,
    modified_by: null,
    amount: 200,
    terms: TERMS,
    payment_deadline: FUTURE,
    agreed_by_customer_at: null,
    agreed_by_provider_at: null,
    ...overrides,
  };
}

function reqFor(path: string, body: unknown, user: string | null): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}
const nctx = { params: Promise.resolve({ id: "c-1" }) };

beforeEach(() => {
  capturedUpdate = null;
  capturedNotifications = [];
  demandReleased = false;
  contractRow = draftContract();
});

describe("POST /api/contracts/[id]/negotiate · 3B 微调一次", () => {
  it("正向：金额微调 → terms_diff 落库 + 状态 PENDING_COUNTERPARTY_CONFIRM + 通知对方", async () => {
    const res = await negotiatePOST(
      reqFor("/x", { amount: 180, reason: "议价" }, "prov-1"),
      nctx,
    );
    const json = (await res.json()) as { ok: boolean; termsDiff: Array<{ field: string; before: unknown; after: unknown }> };
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.termsDiff).toHaveLength(1);
    expect(json.termsDiff[0].field).toBe("amountYuan");
    expect(json.termsDiff[0].before).toBe(200);
    expect(json.termsDiff[0].after).toBe(180);
    expect(capturedUpdate?.negotiation_status).toBe("PENDING_COUNTERPARTY_CONFIRM");
    expect(capturedUpdate?.negotiation_round).toBe(1);
    expect(capturedUpdate?.amount).toBe(180);
    expect(capturedNotifications.some((n) => n.user_id === "cust-1")).toBe(true);
  });

  it("负向：第二次微调（round=1）→ 409 NEGOTIATION_EXHAUSTED", async () => {
    contractRow = draftContract({ negotiation_status: "PENDING_COUNTERPARTY_CONFIRM", negotiation_round: 1, modified_by: "prov-1" });
    const res = await negotiatePOST(reqFor("/x", { amount: 150 }, "cust-1"), nctx);
    const json = (await res.json()) as { error: string };
    expect(res.status).toBe(409);
    expect(json.error).toBe("NEGOTIATION_EXHAUSTED");
  });

  it("负向：非当事方 → 403；无登录 → 401", async () => {
    const r1 = await negotiatePOST(reqFor("/x", { amount: 150 }, "stranger"), nctx);
    expect(r1.status).toBe(403);
    const r2 = await negotiatePOST(reqFor("/x", { amount: 150 }, null), nctx);
    expect(r2.status).toBe(401);
  });
});

describe("POST /api/contracts/[id]/confirm · 锁定与作废", () => {
  it("微调后修改方自确 → 409；对方确 → LOCKED + arbitrationAgreement", async () => {
    contractRow = draftContract({
      negotiation_status: "PENDING_COUNTERPARTY_CONFIRM",
      negotiation_round: 1,
      modified_by: "prov-1",
    });
    const self = await confirmPOST(reqFor("/x", { action: "confirm" }, "prov-1"), nctx);
    expect(self.status).toBe(409);
    const other = await confirmPOST(reqFor("/x", { action: "confirm" }, "cust-1"), nctx);
    const json = (await other.json()) as { locked: boolean };
    expect(other.status).toBe(200);
    expect(json.locked).toBe(true);
    expect(capturedUpdate?.negotiation_status).toBe("LOCKED");
    const terms = JSON.parse(String(capturedUpdate?.terms)) as { arbitrationAgreement: boolean };
    expect(terms.arbitrationAgreement).toBe(true);
  });

  it("微调后对方拒绝 → 作废合同并释放需求回 OPEN", async () => {
    contractRow = draftContract({
      negotiation_status: "PENDING_COUNTERPARTY_CONFIRM",
      negotiation_round: 1,
      modified_by: "cust-1",
    });
    const res = await confirmPOST(reqFor("/x", { action: "reject" }, "prov-1"), nctx);
    const json = (await res.json()) as { voided: boolean };
    expect(res.status).toBe(200);
    expect(json.voided).toBe(true);
    expect(capturedUpdate?.fund_status).toBe("CANCELLED");
    expect(demandReleased).toBe(true);
  });

  it("DRAFT：需求方直接确认 → LOCKED；服务方先确认 → 仍 DRAFT 待客户", async () => {
    const byProvider = await confirmPOST(reqFor("/x", { action: "confirm" }, "prov-1"), nctx);
    const j1 = (await byProvider.json()) as { locked: boolean };
    expect(byProvider.status).toBe(200);
    expect(j1.locked).toBe(false);
    contractRow = draftContract();
    const byCustomer = await confirmPOST(reqFor("/x", { action: "confirm" }, "cust-1"), nctx);
    const j2 = (await byCustomer.json()) as { locked: boolean };
    expect(j2.locked).toBe(true);
  });

  it("8A 保持原约：对方 keep → 按 before 还原金额/分期并 LOCKED（不作废）；修改方自 keep → 409", async () => {
    const modifiedTerms = JSON.stringify({
      title: "保洁单",
      amountYuan: 180,
      startsAt: null,
      customNotes: "改后约定",
      stages: [
        { title: "上门", weightPct: 40, acceptance: "到场", amountYuan: 72 },
        { title: "交付", weightPct: 60, acceptance: "完成", amountYuan: 108 },
      ],
      arbitrationAgreement: false,
    });
    contractRow = draftContract({
      negotiation_status: "PENDING_COUNTERPARTY_CONFIRM",
      negotiation_round: 1,
      modified_by: "prov-1",
      amount: 180,
      terms: modifiedTerms,
      terms_diff: [
        { field: "amountYuan", label: "协议金额（元）", before: 200, after: 180, changeType: "modified" },
        {
          field: "customNotes", label: "特别约定", before: null, after: "改后约定", changeType: "added",
        },
      ],
    });
    const selfKeep = await confirmPOST(reqFor("/x", { action: "keep" }, "prov-1"), nctx);
    expect(selfKeep.status).toBe(409);

    const res = await confirmPOST(reqFor("/x", { action: "keep" }, "cust-1"), nctx);
    const json = (await res.json()) as { ok: boolean; keptOriginal?: boolean; locked?: boolean };
    expect(res.status).toBe(200);
    expect(json.keptOriginal).toBe(true);
    expect(json.locked).toBe(true);
    expect(capturedUpdate?.amount).toBe(200);
    expect(capturedUpdate?.negotiation_status).toBe("LOCKED");
    expect(capturedUpdate?.terms_diff).toEqual([]);
    const terms = JSON.parse(String(capturedUpdate?.terms)) as {
      amountYuan: number;
      customNotes?: string;
      stages: Array<{ amountYuan: number }>;
    };
    expect(terms.amountYuan).toBe(200);
    expect(terms.customNotes).toBeUndefined();
    expect(terms.stages.map((s) => s.amountYuan)).toEqual([80, 120]);
  });
});
