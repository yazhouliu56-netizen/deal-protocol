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
  withAuth: (fn: (req: Request, user: { id: string }) => unknown) =>
    (req: Request) => fn(req, { id: "provider-1" }),
}));

vi.mock("@/modules/m11-evidence-log/evidence-chain", () => ({
  appendEvidence: async () => ({ id: "ev-1" }),
}));

const state = {
  updates: [] as Array<{ table: string; row: Record<string, unknown>; filters: Record<string, unknown> }>,
  inserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
  complaints: [] as Array<Record<string, unknown>>,
  verdicts: [] as Array<Record<string, unknown>>,
};

function listFor(table: string, filters: Record<string, unknown>) {
  if (table !== "evidence_log") return null;
  if (filters.event_type === "sos") return [{ payload: { triggered_by: "provider-1" } }];
  if (filters.event_type === "complaint") return state.complaints;
  if (filters.event_type === "admin_verdict") return state.verdicts;
  return [];
}

function makeBuilder(table: string) {
  const filters: Record<string, unknown> = {};
  const b: Record<string, unknown> = {
    select: () => b,
    eq: (col: string, val: unknown) => {
      filters[col] = val;
      return b;
    },
    order: () => b,
    limit: () => b,
    maybeSingle: async () => {
      if (table === "protocols") return { data: { id: "proto-1", demander_id: "customer-1", provider_id: "provider-1", status: "disputed" }, error: null };
      if (table === "demands") return { data: { demander_id: "customer-1", matched_provider_id: "provider-1" }, error: null };
      if (table === "profiles") return { data: { role: "user", roles: [] }, error: null };
      return { data: null, error: null };
    },
    insert: (row: Record<string, unknown>) => {
      state.inserts.push({ table, row });
      return b;
    },
    update: (row: Record<string, unknown>) => {
      state.updates.push({ table, row, filters });
      return b;
    },
    then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
      Promise.resolve({ data: listFor(table, filters), error: null }).then(res, rej),
  };
  return b;
}

const svc = { from: (table: string) => makeBuilder(table) };
vi.mock("@/lib/supabase-client", () => ({ getServiceClient: () => svc }));

import { POST } from "./route";

function postReq() {
  return new Request("http://test/api/sos/resolve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ protocolId: "proto-1" }),
  });
}

const FROZEN_COMPLAINT = {
  id: "complaint-1",
  payload: { target_user_id: "provider-1", severity: "high", auto_frozen: true, reporter_id: "customer-1" },
};

beforeEach(() => {
  state.updates = [];
  state.inserts = [];
  state.complaints = [];
  state.verdicts = [];
});

describe("POST /api/sos/resolve 未决高危投诉防绕过（第3A刀）", () => {
  it("无未决高危投诉 → 正常恢复双表在线", async () => {
    const res = await POST(postReq());
    const j = (await res.json()) as { ok?: boolean; onlineRestored?: boolean };
    expect(res.status).toBe(200);
    expect(j.ok).toBe(true);
    expect(j.onlineRestored).toBe(true);
    expect(state.updates.some((u) => u.table === "profiles" && u.row.is_online === true)).toBe(true);
    expect(state.updates.some((u) => u.table === "provider_categories" && u.row.is_online === true)).toBe(true);
  });

  it("存在未决 auto_frozen 高危投诉 → 协议照常解除但拒绝恢复在线，提示原因", async () => {
    state.complaints = [FROZEN_COMPLAINT];
    const res = await POST(postReq());
    const j = (await res.json()) as { ok?: boolean; onlineRestored?: boolean; freezeReason?: string };
    expect(res.status).toBe(200);
    expect(j.ok).toBe(true);
    expect(j.onlineRestored).toBe(false);
    expect(j.freezeReason).toContain("未决");
    // 协议状态仍照常流转
    expect(state.updates.some((u) => u.table === "protocols" && u.row.status === "pending_confirm")).toBe(true);
    // 不恢复在线（不得出现 is_online=true 的双表更新）
    expect(state.updates.some((u) => u.row.is_online === true)).toBe(false);
  });

  it("已有 admin_verdict 结案后 → 正常恢复在线", async () => {
    state.complaints = [FROZEN_COMPLAINT];
    state.verdicts = [{ payload: { complaint_id: "complaint-1", action: "dismiss" } }];
    const res = await POST(postReq());
    const j = (await res.json()) as { onlineRestored?: boolean };
    expect(res.status).toBe(200);
    expect(j.onlineRestored).toBe(true);
    expect(state.updates.some((u) => u.table === "profiles" && u.row.is_online === true)).toBe(true);
  });

  it("非冻结投诉（auto_frozen 缺失/普通）不拦截恢复", async () => {
    state.complaints = [
      { id: "complaint-2", payload: { target_user_id: "provider-1", severity: "normal", auto_frozen: false } },
      { id: "complaint-3", payload: { target_user_id: "someone-else", severity: "high", auto_frozen: true } },
    ];
    const res = await POST(postReq());
    const j = (await res.json()) as { onlineRestored?: boolean };
    expect(res.status).toBe(200);
    expect(j.onlineRestored).toBe(true);
  });
});
