import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

const authState = vi.hoisted(() => ({ authed: true }));
vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }) => unknown) =>
    (req: Request) =>
      authState.authed
        ? fn(req, { id: "reporter-1" })
        : { status: 401, json: async () => ({ error: "Unauthorized" }) },
}));

const state = {
  inserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
  updates: [] as Array<{ table: string; row: Record<string, unknown>; filters: Record<string, unknown> }>,
  upserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
  relation: false,
  household: {} as Record<string, string[]>,
  contractParties: null as { customer_id: string; provider_id: string } | null,
  protocolParties: null as { demander_id: string; provider_id: string } | null,
  demandParties: null as { demander_id: string; matched_provider_id: string | null; target_provider_id?: string | null } | null,
};

function resolveSingle(table: string, filters: Record<string, unknown>) {
  if (table === "contracts") {
    if (filters.id) return state.contractParties;
    return state.relation ? { id: "c-pair" } : null;
  }
  if (table === "protocols") {
    if (filters.id) return state.protocolParties;
    return state.relation ? { id: "p-pair" } : null;
  }
  if (table === "demands") {
    if (filters.id) return state.demandParties;
    return state.relation ? { id: "d-pair" } : null;
  }
  if (table === "evidence_log") {
    const last = state.inserts.filter((i) => i.table === "evidence_log").at(-1);
    return last ? { ...last.row, id: "complaint-1" } : null;
  }
  return null;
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
    maybeSingle: async () => ({ data: resolveSingle(table, filters), error: null }),
    single: async () => ({ data: resolveSingle(table, filters), error: null }),
    insert: (row: Record<string, unknown>) => {
      state.inserts.push({ table, row });
      return b;
    },
    update: (row: Record<string, unknown>) => {
      state.updates.push({ table, row, filters });
      return b;
    },
    upsert: (row: Record<string, unknown>) => {
      state.upserts.push({ table, row });
      return b;
    },
    then: (res: (v: unknown) => void, rej?: (e: unknown) => void) => {
      const data =
        table === "group_members"
          ? (state.household[String(filters.user_id ?? "")] ?? []).map((group_id) => ({ group_id }))
          : null;
      return Promise.resolve({ data, error: null }).then(res, rej);
    },
  };
  return b;
}

const svc = { from: (table: string) => makeBuilder(table) };
vi.mock("@/lib/supabase-client", () => ({ getServiceClient: () => svc }));

import { POST } from "./route";

function postReq(body: Record<string, unknown>) {
  return new Request("http://test/api/complaints", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  authState.authed = true;
  state.inserts = [];
  state.updates = [];
  state.upserts = [];
  state.relation = false;
  state.household = {};
  state.contractParties = null;
  state.protocolParties = null;
  state.demandParties = null;
});

const HIGH_REASON = "对方在服务中多次言语骚扰并纠缠不放，联系电话13800138000";

describe("POST /api/complaints（第3A刀）", () => {
  it("未登录 → 401", async () => {
    authState.authed = false;
    const res = (await POST(postReq({ targetUserId: "target-1", category: "other", reason: "事实说明足够长" }))) as unknown as {
      status: number;
    };
    expect(res.status).toBe(401);
    expect(state.inserts).toHaveLength(0);
  });

  it("举报自己 → 400；短说明 → 400；非法分类 → 400", async () => {
    const self = await POST(postReq({ targetUserId: "reporter-1", category: "other", reason: "事实说明足够长" }));
    expect(self.status).toBe(400);
    const short = await POST(postReq({ targetUserId: "target-1", category: "other", reason: "短" }));
    expect(short.status).toBe(400);
    const badCat = await POST(postReq({ targetUserId: "target-1", category: "nope", reason: "事实说明足够长" }));
    expect(badCat.status).toBe(400);
    expect(state.inserts).toHaveLength(0);
  });

  it("高危+有交易关系 → 双表停单+双向隔离，order_id=null 入库且敏感号已掩码", async () => {
    state.relation = true;
    const res = await POST(
      postReq({ targetUserId: "target-1", category: "harassment_safety", reason: HIGH_REASON, contractId: "contract-1" }),
    );
    const j = (await res.json()) as { ok?: boolean; complaintId?: string; severity?: string; autoFrozen?: boolean };
    expect(res.status).toBe(200);
    expect(j.ok).toBe(true);
    expect(j.complaintId).toBe("complaint-1");
    expect(j.severity).toBe("high");
    expect(j.autoFrozen).toBe(true);

    const ins = state.inserts.find((i) => i.table === "evidence_log");
    expect(ins).toBeTruthy();
    expect(ins!.row.order_id).toBeNull();
    expect(ins!.row.event_type).toBe("complaint");
    expect(ins!.row.captured_by).toBe("reporter-1");
    const payload = ins!.row.payload as Record<string, unknown>;
    expect(payload.target_user_id).toBe("target-1");
    expect(payload.category).toBe("harassment_safety");
    expect(payload.severity).toBe("high");
    expect(payload.reporter_id).toBe("reporter-1");
    expect(payload.contract_id).toBe("contract-1");
    expect(payload.auto_frozen).toBe(true);
    expect(payload.verified_relation).toBe(true);
    expect(String(payload.reason)).not.toContain("13800138000");
    expect(String(payload.reason)).toContain("138****8000");

    const profileOff = state.updates.find((u) => u.table === "profiles");
    const catOff = state.updates.find((u) => u.table === "provider_categories");
    expect(profileOff?.row.is_online).toBe(false);
    expect(profileOff?.filters.id).toBe("target-1");
    expect(catOff?.row.is_online).toBe(false);
    expect(catOff?.filters.user_id).toBe("target-1");

    const blocks = state.upserts.filter((u) => u.table === "user_blocks").map((u) => u.row);
    expect(blocks).toContainEqual({ blocker_id: "reporter-1", blocked_id: "target-1" });
    expect(blocks).toContainEqual({ blocker_id: "target-1", blocked_id: "reporter-1" });
  });

  it("高危+同家庭关系（无交易单）→ 同样先封", async () => {
    state.household = { "reporter-1": ["g-1"], "target-1": ["g-1"] };
    const res = await POST(postReq({ targetUserId: "target-1", category: "solicitation_loan", reason: HIGH_REASON }));
    const j = (await res.json()) as { severity?: string; autoFrozen?: boolean };
    expect(res.status).toBe(200);
    expect(j.severity).toBe("high");
    expect(j.autoFrozen).toBe(true);
    expect(state.updates.some((u) => u.row.is_online === false)).toBe(true);
  });

  it("高危+陌生人（公开名片举报）→ 入库但不自动冻结、无停单无隔离", async () => {
    const res = await POST(postReq({ targetUserId: "target-9", category: "harassment_safety", reason: HIGH_REASON }));
    const j = (await res.json()) as { severity?: string; autoFrozen?: boolean };
    expect(res.status).toBe(200);
    expect(j.severity).toBe("high");
    expect(j.autoFrozen).toBe(false);
    expect(state.updates).toHaveLength(0);
    expect(state.upserts).toHaveLength(0);
    const payload = state.inserts[0].row.payload as Record<string, unknown>;
    expect(payload.auto_frozen).toBe(false);
    expect(payload.verified_relation).toBe(false);
  });

  it("普通分类（service_breach）即使有交易关系也不先封 → severity=normal", async () => {
    state.relation = true;
    const res = await POST(postReq({ targetUserId: "target-1", category: "service_breach", reason: "对方未按约定完成服务内容缺项很多" }));
    const j = (await res.json()) as { severity?: string; autoFrozen?: boolean };
    expect(res.status).toBe(200);
    expect(j.severity).toBe("normal");
    expect(j.autoFrozen).toBe(false);
    expect(state.updates).toHaveLength(0);
    expect(state.upserts).toHaveLength(0);
  });
});
