import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
  after: () => {},
}))

vi.mock("next/cache", () => ({
  revalidatePath: () => {},
}))

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }) => unknown) => fn,
}))

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: () => ({ allowed: true, resetAt: 0 }),
  rateLimitResponse: () => ({ status: 429, json: async () => ({}) }),
  RULE_DEFAULT: {},
}))

vi.mock("@/lib/platform/config", () => ({
  getConfig: async () => ({ fees: { publishFee: { freePerDay: 99, unitPrice: 1 } } }),
}))

const svcFrom = vi.fn()

vi.mock("@/lib/supabase-route-client", () => ({
  getRouteClient: async () => ({ from: svcFrom }),
}))

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: svcFrom }),
}))

const { POST } = await import("./route");

const USER = { id: "demander-1" }
const FULL_PROFILE = {
  verification_status: "approved",
  phone_verified_at: "2026-09-01T00:00:00Z",
  verification_id_number: "110101199001011234",
  face_verified_at: "2026-09-01T00:00:00Z",
  created_at: "2026-09-27T00:00:00Z",
}

function makeReq(body: unknown): Request {
  return new Request("http://localhost:3000/api/demands", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
}

let insertedRows: Record<string, unknown>[];
let protocolRows: Record<string, unknown>[];
let demandInsertError: { message: string } | null;
let deletedProtocols: string[];
let dupProtoRow: Record<string, unknown> | null;
let dupDemandRow: Record<string, unknown> | null;
let recentDupRow: Record<string, unknown> | null;
let protocolUpdates: Array<Record<string, unknown>>;
let accountGroupRow: Record<string, unknown> | null;

function mockSvc() {
  insertedRows = [];
  protocolRows = [];
  demandInsertError = null;
  deletedProtocols = [];
  dupProtoRow = null;
  dupDemandRow = null;
  recentDupRow = null;
  protocolUpdates = [];
  accountGroupRow = null;
  svcFrom.mockImplementation((table: string) => {
    if (table === "profiles") {
      return {
        select: () => ({ eq: () => ({ single: async () => ({ data: FULL_PROFILE, error: null }) }) }),
      };
    }
    if (table === "protocols") {
      const protoChain = (): Record<string, unknown> => {
        const c: Record<string, unknown> = {
          eq: () => c,
          order: () => c,
          limit: () => c,
          maybeSingle: async () => ({ data: dupProtoRow ?? protocolRows[protocolRows.length - 1] ?? null, error: null }),
          single: async () => ({ data: dupProtoRow, error: null }),
        };
        return c;
      };
      return {
        select: () => protoChain(),
        insert: (row: Record<string, unknown>) => {
          protocolRows.push(row);
          return { select: () => ({ single: async () => ({ data: { id: "p-1" }, error: null }) }) };
        },
        update: (row: Record<string, unknown>) => {
          protocolUpdates.push(row);
          return { eq: async () => ({ error: null }) };
        },
        delete: () => ({ eq: (col: string, val: string) => {
          void col;
          deletedProtocols.push(val);
          return Promise.resolve({ error: null });
        } }),
      };
    }
    if (table === "demands") {
      const demandChain = (cols: string): Record<string, unknown> => {
        const pick = () => (cols.includes("protocol_id") ? recentDupRow : dupDemandRow);
        const c: Record<string, unknown> = {
          eq: () => c,
          gte: () => c,
          order: () => c,
          limit: () => c,
          maybeSingle: async () => ({ data: pick(), error: null }),
          single: async () => ({ data: pick(), error: null }),
        };
        return c;
      };
      return {
        select: (_cols: string, opts?: { count?: string }) =>
          opts?.count
            ? { eq: () => ({ gte: async () => ({ count: 0, error: null }) }) }
            : demandChain(_cols),
        insert: (row: Record<string, unknown>) => ({
          select: () => ({
            single: async () => {
              if (demandInsertError) return { data: null, error: demandInsertError };
              insertedRows.push(row);
              return { data: { id: "d-1" }, error: null };
            },
          }),
        }),
      };
    }
    if (table === "account_groups") {
      return {
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: accountGroupRow, error: null }) }),
          in: async () => ({ data: accountGroupRow ? [accountGroupRow] : [], error: null }),
        }),
      };
    }
    if (table === "group_members") {
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: accountGroupRow ? { id: "gm-1" } : null, error: null }) }),
            // notifyHouseholdOrderCreated 直接 await 列表查询
            then: (res: (v: unknown) => void) => Promise.resolve({ data: [], error: null }).then(res),
          }),
        }),
        insert: () => Promise.resolve({ error: null }),
      };
    }
    if (table === "custom_dim_floors") {
      return { select: () => ({ eq: async () => ({ data: [], error: null }) }) };
    }
    throw new Error(`unexpected table ${table}`);
  });
}

beforeEach(() => {
  svcFrom.mockReset();
  mockSvc();
});

const NOW = 1_800_000_000_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe("POST /api/demands · 预约建单（R-0928-12）", () => {
  it("即时单（无时段）：OPEN 且不带时段键（老库字节等价）", async () => {
    const res = await POST(makeReq({ title: "修水管", budget: 100, category: "维修" }), USER);
    expect(res.status).toBe(201);
    expect(insertedRows).toHaveLength(1);
    const row = insertedRows[0] as Record<string, unknown>;
    expect(row.status).toBe("OPEN");
    expect("timeslot_start" in row).toBe(false);
    expect("timeslot_end" in row).toBe(false);
  });

  it("未来时段：BOOKED＋归一化时段列", async () => {
    const res = await POST(
      makeReq({
        title: "周三保洁",
        budget: 200,
        category: "保洁",
        timeslotStart: iso(NOW + 7 * 24 * 3600_000),
        timeslotEnd: iso(NOW + 7 * 24 * 3600_000 + 2 * 3600_000),
      }),
      USER,
    );
    expect(res.status).toBe(201);
    const row = insertedRows[0] as Record<string, unknown>;
    expect(row.status).toBe("BOOKED");
    expect(typeof row.timeslot_start).toBe("string");
    expect(typeof row.timeslot_end).toBe("string");
  });

  it("非法时段（倒挂）：400", async () => {
    const res = await POST(
      makeReq({
        title: "保洁",
        budget: 200,
        category: "保洁",
        timeslotStart: iso(NOW + 2 * 3600_000),
        timeslotEnd: iso(NOW + 3600_000),
      }),
      USER,
    );
    expect(res.status).toBe(400);
    expect(insertedRows).toHaveLength(0);
  });

  it("老库缺时段列：预约单 fail-closed 报迁移＋补偿删 protocol", async () => {
    demandInsertError = { message: 'column "timeslot_start" does not exist' };
    const res = await POST(
      makeReq({
        title: "周三保洁",
        budget: 200,
        category: "保洁",
        timeslotStart: iso(NOW + 7 * 24 * 3600_000),
        timeslotEnd: iso(NOW + 7 * 24 * 3600_000 + 2 * 3600_000),
      }),
      USER,
    );
    expect(res.status).toBe(500);
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain("timeslot");
    expect(deletedProtocols).toEqual(["p-1"]);
  });
});

describe("POST /api/demands · 3A H8 动态字段全存库", () => {
  it("ammoId/bizParams/startsAt 落 category_fields，risk_tier 来自模板解析", async () => {
    const startsAt = iso(NOW + 2 * 3600_000);
    const res = await POST(
      makeReq({
        title: "周六保洁",
        budget: 180,
        category: "保洁",
        ammoId: "housekeeping-v1",
        bizParams: { customRequirements: { note: "自带工具" } },
        startsAt,
      }),
      USER,
    );
    expect(res.status).toBe(201);
    expect(protocolRows).toHaveLength(1);
    const payload = protocolRows[0] as Record<string, unknown>;
    const fields = payload.category_fields as Record<string, unknown>;
    expect(fields.ammoId).toBe("housekeeping-v1");
    expect(fields.bizParams).toEqual({ customRequirements: { note: "自带工具" } });
    expect(fields.startsAt).toBe(startsAt);
    expect(fields.budget).toBe(180);
    expect(["low", "medium", "high"]).toContain(payload.risk_tier);
    expect(typeof payload.response_mode).toBe("string");
  });

  it("数字型 startsAt 归一为 ISO 字符串落库", async () => {
    const res = await POST(
      makeReq({ title: "装机", budget: 80, category: "维修", startsAt: NOW + 3600_000 }),
      USER,
    );
    expect(res.status).toBe(201);
    const fields = protocolRows[0].category_fields as Record<string, unknown>;
    expect(fields.startsAt).toBe(iso(NOW + 3600_000));
    expect(fields.ammoId).toBeUndefined();
  });
});

describe("POST /api/demands · 9 批防重幂等", () => {
  it("同 clientRequestId 重提 → 返回既有单且不重复写库", async () => {
    dupProtoRow = { id: "p-dup" };
    dupDemandRow = { id: "d-dup" };
    const res = await POST(
      makeReq({ title: "同城跑腿", budget: 55, category: "同城跑腿", clientRequestId: "req-abc-123" }),
      USER,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { id: string; demandId: string; idempotent: boolean };
    expect(json.idempotent).toBe(true);
    expect(json.id).toBe("p-dup");
    expect(json.demandId).toBe("d-dup");
    expect(protocolRows).toHaveLength(0);
    expect(insertedRows).toHaveLength(0);
  });

  it("无键短窗重复（同标题同价 10 秒内）→ 返回既有单不写库", async () => {
    recentDupRow = { id: "d-recent", protocol_id: "p-recent" };
    const res = await POST(makeReq({ title: "同城跑腿", budget: 55, category: "同城跑腿" }), USER);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { id: string; idempotent: boolean };
    expect(json.idempotent).toBe(true);
    expect(json.id).toBe("p-recent");
    expect(protocolRows).toHaveLength(0);
  });

  it("clientRequestId 落 category_fields 供后续命中", async () => {
    const res = await POST(
      makeReq({ title: "同城跑腿", budget: 55, category: "同城跑腿", clientRequestId: "req-xyz-9" }),
      USER,
    );
    expect(res.status).toBe(201);
    const fields = protocolRows[0].category_fields as Record<string, unknown>;
    expect(fields.clientRequestId).toBe("req-xyz-9");
  });
});

describe("POST /api/demands · 第2A刀家庭禁忌注入", () => {
  it("家庭单发单后脱敏禁忌回写 protocol 分类字段（bizParams + 预览交付要求），不阻断 201", async () => {
    accountGroupRow = {
      id: "11111111-1111-1111-1111-111111111111", group_type: "household", name: "幸福一家",
      owner_user_id: "demander-1", invite_code: "CODE1234",
      shared_assets: { taboos: "忌油漆味；联系电话13800138000" },
    };
    const res = await POST(
      makeReq({
        title: "周六保洁", budget: 200, category: "保洁",
        accountGroupId: "11111111-1111-1111-1111-111111111111",
        bizParams: {
          accountGroupId: "11111111-1111-1111-1111-111111111111",
          protocolPreview: { title: "保洁草案", responsibilities: ["按约定范围保洁"], acceptanceRules: [], breachNotes: [] },
        },
      }),
      USER,
    );
    expect(res.status).toBe(201);
    expect(protocolUpdates).toHaveLength(1);
    const cf = protocolUpdates[0].category_fields as Record<string, unknown>;
    const bp = cf.bizParams as Record<string, unknown>;
    expect(bp.householdTaboos).toEqual(["忌油漆味", "联系电话138****8000"]);
    const prev = bp.protocolPreview as { responsibilities: string[] };
    expect(prev.responsibilities.some((r) => r.startsWith("家庭禁忌"))).toBe(true);
    expect(JSON.stringify(protocolUpdates)).not.toContain("13800138000");
    const demandRow = insertedRows[0] as Record<string, unknown>;
    expect(demandRow.account_group_id).toBe("11111111-1111-1111-1111-111111111111");
  });
});
