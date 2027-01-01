import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

let currentUserId = "prov1";
vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }, ...a: unknown[]) => unknown) =>
    (req: Request, ctx?: unknown) => fn(req, { id: currentUserId }, ctx ?? { params: Promise.resolve({ id: "row1" }) }),
}));

type Row = Record<string, unknown>;
const rowRow: Row = {
  id: "row1", contract_id: "ct1", title: "第一期", amount: 100, step_number: 1,
  status: "PENDING", sla_hours: 24, auto_confirm_at: null,
};
let contractRow: Row = {};
const evidenceRows: Row[] = [];
const updates: Row[] = [];

function chain(table: string) {
  const filters: Array<[string, unknown]> = [];
  const single =
    table === "milestone_schedules" ? rowRow :
    table === "contracts" ? contractRow : null;
  const baseRows = (): Row[] => {
    if (table === "evidence_log") {
      let rows = [...evidenceRows];
      for (const [col, val] of filters) {
        if (col === "event_type") rows = rows.filter((r) => r.event_type === val);
        if (col === "__in_event_type" && Array.isArray(val)) rows = rows.filter((r) => val.includes(r.event_type as string));
      }
      return rows;
    }
    return [];
  };
  const c: Record<string, unknown> = {
    select: () => c,
    eq: (col: string, val: unknown) => { filters.push([col, val]); return c; },
    in: (col: string, val: unknown) => { filters.push([`__in_${col}`, val]); return c; },
    order: () => c,
    limit: () => c,
    maybeSingle: async () => ({ data: single, error: null }),
    single: async () => ({ data: single, error: null }),
    update: (row: Row) => { updates.push(row); return c; },
    insert: () => Promise.resolve({ error: null }),
    then: (res: (v: unknown) => void) => {
      if (table === "milestone_schedules" && updates.length > 0) res({ data: [{ id: "row1" }], error: null });
      else res({ data: baseRows(), error: null });
    },
  };
  return c;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (table: string) => chain(table) }),
}));

const { POST } = await import("./route");

function postReq() {
  return new Request("http://x/api/milestones/row1/submit", { method: "POST", body: "{}" });
}
const ctx = { params: Promise.resolve({ id: "row1" }) };

beforeEach(() => {
  currentUserId = "prov1";
  evidenceRows.length = 0;
  updates.length = 0;
  contractRow = {
    id: "ct1", customer_id: "cust1", provider_id: "prov1",
    dispute_status: null, fund_status: "HELD", paused_at: null,
    amount: 200, terms: "{}", demand_id: "d1", certificate_images: null,
  };
});

describe("POST /api/milestones/[id]/submit 凭证兜底（第2-1B刀）", () => {
  it("暂停时仍优先 409 CONTRACT_PAUSED（无凭证也不抢先）", async () => {
    contractRow = { ...contractRow, paused_at: "2026-12-20T10:00:00Z" };
    const res = (await POST(postReq(), ctx)) as { status: number; json: () => Promise<{ error?: string }> };
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain("CONTRACT_PAUSED");
    expect(updates).toHaveLength(0);
  });

  it("无任何凭证 → 400 PROOF_REQUIRED 不交验", async () => {
    const res = (await POST(postReq(), ctx)) as { status: number; json: () => Promise<{ error?: string; code?: string }> };
    expect(res.status).toBe(400);
    const j = await res.json();
    expect(j.code).toBe("PROOF_REQUIRED");
    expect(updates).toHaveLength(0);
  });

  it("已有 proof_upload（order_id=合同）→ 放行交验", async () => {
    evidenceRows.push({ event_type: "proof_upload", order_id: "ct1", payload: { description: "现场照" } });
    const res = (await POST(postReq(), ctx)) as { status: number; json: () => Promise<{ submitted?: boolean }> };
    expect(res.status).toBe(200);
    expect((await res.json()).submitted).toBe(true);
  });

  it("已有 safety_briefing → 放行交验", async () => {
    evidenceRows.push({ event_type: "safety_briefing", order_id: null, payload: { contract_id: "ct1" } });
    const res = (await POST(postReq(), ctx)) as { status: number; json: () => Promise<{ submitted?: boolean }> };
    expect(res.status).toBe(200);
    expect((await res.json()).submitted).toBe(true);
  });

  it("合同已有 certificate_images → 放行交验", async () => {
    contractRow = { ...contractRow, certificate_images: ["https://example.com/proof.jpg"] };
    const res = (await POST(postReq(), ctx)) as { status: number; json: () => Promise<{ submitted?: boolean }> };
    expect(res.status).toBe(200);
    expect((await res.json()).submitted).toBe(true);
  });

  it("非服务方调用仍优先身份守卫 403（不走凭证校验）", async () => {
    currentUserId = "intruder1";
    const res = (await POST(postReq(), ctx)) as { status: number; json: () => Promise<{ error?: string }> };
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain("仅服务方");
  });
});
