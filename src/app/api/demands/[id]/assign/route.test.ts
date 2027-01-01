import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}))

vi.mock("next/cache", () => ({
  revalidatePath: () => {},
}))

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }, ...rest: unknown[]) => unknown) =>
    (req: Request, ctx?: unknown) =>
      fn(req, { id: "provider-1" }, ctx ?? { params: Promise.resolve({ id: "d-1" }) }),
}))

vi.mock("@/lib/gang-rules", () => ({
  checkMutualBrushPair: async () => ({ hit: false }),
  meetupSafetyPackage: () => ({ send: false, reasons: [] }),
}))

vi.mock("@/ammo/registry", () => ({
  resolveAmmoByFreeText: () => null,
  getAmmoById: () => ({ supplyCluster: "C1" }),
  // contract-builder → protocol-definitions 顶层需要以下两名（空表即可，兜底条款照常生成）
  DYNAMIC_AMMO_POOL: new Map(),
  OFFICIAL_AMMO: {},
}))

vi.mock("@/lib/platform/config", () => ({
  getConfig: async () => ({ fees: {} }),
}))

// 3B：智能协议生成走网关——考卷内强制无 provider，触发结构化兜底合成（确定性、无网络）
vi.mock("@/adapters/ai/gateway/engine", () => ({
  completeText: async () => ({ ok: false, content: "", detail: "mock-no-provider" }),
}))

const routeFrom = vi.fn()
const svcFrom = vi.fn()

vi.mock("@/lib/supabase-route-client", () => ({
  getRouteClient: async () => ({ from: routeFrom }),
}))

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: svcFrom }),
  getSupabase: () => ({ from: svcFrom }),
}))

const { POST } = await import("./route")

const FULL_PROFILE = {
  verification_status: "approved",
  phone_verified_at: "2026-09-01T00:00:00Z",
  verification_id_number: "110101199001011234",
  face_verified_at: "2026-09-01T00:00:00Z",
  created_at: "2026-09-27T00:00:00Z",
}

const NOW = 1_800_000_000_000;
const iso = (ms: number) => new Date(ms).toISOString();
const H = 3_600_000;

let demandRow: Record<string, unknown> | null;
let activeRows: Record<string, unknown>[] | { __throw: true };
let updateCalls: number;
let notified: unknown[];
let contractRows: Record<string, unknown>[];
let milestoneRows: unknown[];
let protoBiz: Record<string, unknown> = { note: "自带工具" };
let protoStartsAt: string | null = null;
let protoDuration: number | null = null;
let skillTierState: string | null = null;
let certsState: unknown = undefined;
let qualRowsState: Array<Record<string, unknown>> = [];
let profileOnlineState: boolean | undefined = undefined;
let categoryOnlineRowsState: Array<Record<string, unknown>> = [];
let creditRowState: Record<string, unknown> | null = null;
let protoCategoryState = "家政保洁";

function makeReq(body?: Record<string, unknown>): Request {
  return new Request("http://localhost:3000/api/demands/d-1/assign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}

function mockAll() {
  updateCalls = 0;
  notified = [];
  contractRows = [];
  milestoneRows = [];
  let eqCalls = 0;
  routeFrom.mockImplementation((table: string) => {
    if (table === "profiles") {
      return {
        select: () => ({ eq: () => ({ single: async () => ({ data: { ...FULL_PROFILE, ...(profileOnlineState !== undefined ? { is_online: profileOnlineState } : {}) }, error: null }) }) }),
      };
    }
    if (table !== "demands") throw new Error(`route unexpected table ${table}`);
    return {
      select: () => ({ eq: () => ({ single: async () => ({ data: demandRow, error: null }) }) }),
      update: () => {
        updateCalls += 1;
        return {
          eq: () => {
            eqCalls += 1;
            if (eqCalls === 1) {
              return {
                eq: () => ({
                  select: async () => ({ data: [{ id: "d-1" }], error: null }),
                }),
                in: () => ({
                  select: async () => ({ data: [{ id: "d-1" }], error: null }),
                }),
              };
            }
            return Promise.resolve({ error: null });
          },
        };
      },
    };
  });
  svcFrom.mockImplementation((table: string) => {
    if (table === "profiles") {
      return {
        select: () => ({
          eq: () => ({
            single: async () => ({ data: FULL_PROFILE, error: null }),
            maybeSingle: async () => ({ data: { ...FULL_PROFILE, name: "阿强", skills_risk_tier: skillTierState, verification_certificates: certsState, ...(profileOnlineState !== undefined ? { is_online: profileOnlineState } : {}) }, error: null }),
          }),
        }),
      };
    }
    if (table === "protocols") {
      return {
        update: () => ({ eq: () => Promise.resolve({ error: null }) }),
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: {
                category_fields: {
                  stages: [
                    { title: "上门服务", weightPct: 40, acceptance: "到场" },
                    { title: "完工交付", weightPct: 60, acceptance: "验收通过" },
                  ],
                  ammoId: "housekeeping-v1",
                  category: protoCategoryState,
                  bizParams: protoBiz,
                  ...(protoStartsAt ? { startsAt: protoStartsAt } : {}),
                  ...(protoDuration ? { durationMinutes: protoDuration } : {}),
                },
                core_fields: { description: "厨房保洁" },
                category: protoCategoryState,
              },
              error: null,
            }),
          }),
          in: async () => ({ data: [], error: null }),
        }),
      };
    }
    if (table === "provider_categories") {
      return {
        select: () => ({
          eq: () => Promise.resolve({ data: categoryOnlineRowsState, error: null }),
        }),
      };
    }
    if (table === "credit_records") {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: creditRowState, error: null }),
          }),
        }),
      };
    }
    if (table === "provider_qualifications") {
      return {
        select: () => ({
          eq: () => Promise.resolve({ data: qualRowsState, error: null }),
        }),
      };
    }
    if (table === "contracts") {
      return {
        select: () => ({ eq: () => ({ limit: async () => ({ data: [], error: null }) }) }),
        insert: (row: Record<string, unknown>) => {
          contractRows.push(row);
          return {
            select: () => ({
              single: async () => ({ data: { id: "c-1" }, error: null }),
            }),
          };
        },
      };
    }
    if (table === "milestone_schedules") {
      return {
        insert: async (rows: unknown) => {
          milestoneRows.push(rows);
          return { error: null };
        },
      };
    }
    if (table === "demands") {
      return {
        select: () => ({
          eq: () => ({
            in: async () => {
              if (Array.isArray(activeRows)) return { data: activeRows, error: null };
              throw new Error("db down");
            },
          }),
        }),
      };
    }
    if (table === "notifications" || table === "metric_events") {
      return {
        insert: async (rows: unknown) => {
          notified.push(rows);
          return { error: null };
        },
      };
    }
    throw new Error(`svc unexpected table ${table}`);
  });
}

beforeEach(() => {
  routeFrom.mockReset();
  svcFrom.mockReset();
  demandRow = { id: "d-1", demander_id: "demander-1", title: "保洁" };
  activeRows = [];
  protoBiz = { note: "自带工具" };
  protoStartsAt = null;
  protoDuration = null;
  skillTierState = null;
  certsState = undefined;
  qualRowsState = [];
  profileOnlineState = undefined;
  categoryOnlineRowsState = [];
  creditRowState = null;
  protoCategoryState = "家政保洁";
  mockAll();
});

describe("POST assign · 撞单保护（R-0928-12）", () => {
  it("即时单（无时段）：不查在途，直接放行 200", async () => {
    const res = await POST(makeReq());
    const json = (await res.json()) as { success: boolean };
    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(svcFrom).not.toHaveBeenCalledWith("demands");
    expect(updateCalls).toBeGreaterThan(0);
  });

  it("预约单无冲突：200＋武装位", async () => {
    demandRow = {
      ...demandRow,
      timeslot_start: iso(NOW + H),
      timeslot_end: iso(NOW + 2 * H),
    };
    activeRows = [];
    mockAll();
    const res = await POST(makeReq());
    const json = (await res.json()) as { success: boolean; meetupGuard: { level: string; reasons: string[] } };
    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.meetupGuard.level).toBe("ENHANCED");
    expect(json.meetupGuard.reasons).toContain("first-order");
  });

  it("预约单撞单：409 SLOT_CONFLICT，不写库", async () => {
    demandRow = {
      ...demandRow,
      timeslot_start: iso(NOW + H),
      timeslot_end: iso(NOW + 2 * H),
    };
    activeRows = [{ timeslot_start: iso(NOW + 1.5 * H), timeslot_end: iso(NOW + 3 * H) }];
    mockAll();
    const res = await POST(makeReq());
    const json = (await res.json()) as { reason: string; code: string };
    expect(res.status).toBe(409);
    expect(json.code).toBe("SLOT_CONFLICT");
    expect(updateCalls).toBe(0);
  });

  it("预约单（BOOKED）可提前接：锁定时段", async () => {
    demandRow = {
      id: "d-1",
      demander_id: "demander-1",
      title: "保洁",
      status: "BOOKED",
      timeslot_start: iso(NOW + 7 * 24 * H),
      timeslot_end: iso(NOW + 7 * 24 * H + 2 * H),
    };
    activeRows = [];
    mockAll();
    const res = await POST(makeReq());
    const json = (await res.json()) as { success: boolean };
    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
  });

  it("在途查询异常：第 5 批 fail-closed 拒绝 409 SLOT_CHECK_FAILED", async () => {
    demandRow = {
      ...demandRow,
      timeslot_start: iso(NOW + H),
      timeslot_end: iso(NOW + 2 * H),
    };
    activeRows = { __throw: true };
    mockAll();
    const res = await POST(makeReq());
    const json = (await res.json()) as { code?: string };
    expect(res.status).toBe(409);
    expect(json.code).toBe("SLOT_CHECK_FAILED");
    expect(updateCalls).toBe(0);
  });

  it("第 5 批 startsAt-only 候选单（无 timeslot_end）撞单被拦 409", async () => {
    demandRow = { ...demandRow, protocol_id: "p-1" };
    protoStartsAt = iso(NOW + H);
    protoDuration = 60;
    activeRows = [{ timeslot_start: iso(NOW + 1.5 * H), timeslot_end: iso(NOW + 3 * H) }];
    mockAll();
    const res = await POST(makeReq());
    const json = (await res.json()) as { code?: string };
    expect(res.status).toBe(409);
    expect(json.code).toBe("SLOT_CONFLICT");
    expect(updateCalls).toBe(0);
    protoStartsAt = null;
    protoDuration = null;
  });

  it("第 5 批持证门：high + 自由文本登记（未审）→ 409 SKILLS_CERT_REQUIRED 不写库", async () => {
    skillTierState = "high";
    certsState = [{ note: "高压电工证已年审", source: "manual-register", verified: false, status: "pending_review" }];
    qualRowsState = [];
    mockAll();
    const res = await POST(makeReq());
    const json = (await res.json()) as { code?: string };
    expect(res.status).toBe(409);
    expect(json.code).toBe("SKILLS_CERT_REQUIRED");
    expect(updateCalls).toBe(0);
  });

  it("第 5 批持证门：high + ADMIN_APPROVED 已审标记 → 放行 200", async () => {
    skillTierState = "high";
    certsState = ["ADMIN_APPROVED:2026-12-20"];
    mockAll();
    const res = await POST(makeReq());
    expect(res.status).toBe(200);
  });

  it("第1A刀离线门：profiles.is_online=false（SOS 停单）→ 403 PROVIDER_OFFLINE 不写库", async () => {
    profileOnlineState = false;
    mockAll();
    const res = await POST(makeReq());
    const json = (await res.json()) as { reason?: string; code?: string };
    expect(res.status).toBe(403);
    expect(json.code).toBe("PROVIDER_OFFLINE");
    expect(json.reason).toContain("暂停接单");
    expect(updateCalls).toBe(0);
    profileOnlineState = undefined;
  });

  it("第1A刀离线门：任一类目行 is_online=false → 403 PROVIDER_OFFLINE 不写库", async () => {
    categoryOnlineRowsState = [{ is_online: true }, { is_online: false }];
    mockAll();
    const res = await POST(makeReq());
    const json = (await res.json()) as { code?: string };
    expect(res.status).toBe(403);
    expect(json.code).toBe("PROVIDER_OFFLINE");
    expect(updateCalls).toBe(0);
    categoryOnlineRowsState = [];
  });

  it("3B 禁接己单：demander 即接单者 → 403 SELF_GRAB_FORBIDDEN 不写库", async () => {
    demandRow = { ...demandRow, demander_id: "provider-1", protocol_id: "p-1", price: 200 };
    mockAll();
    const res = await POST(makeReq());
    const json = (await res.json()) as { code?: string };
    expect(res.status).toBe(403);
    expect(json.code).toBe("SELF_GRAB_FORBIDDEN");
    expect(updateCalls).toBe(0);
    expect(contractRows).toHaveLength(0);
  });

  it("3B 接单建合同：PENDING_HELD＋DRAFT＋分期行，网关无 provider 时兜底合成", async () => {
    demandRow = { ...demandRow, protocol_id: "p-1", price: 200, description: "厨房保洁" };
    mockAll();
    const res = await POST(makeReq());
    const json = (await res.json()) as {
      success: boolean; contractId: string | null; agreementSource: string | null;
    };
    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.contractId).toBe("c-1");
    expect(json.agreementSource).toBe("structured-fallback");
    expect(contractRows).toHaveLength(1);
    const crow = contractRows[0] as Record<string, unknown>;
    expect(crow.fund_status).toBe("PENDING_HELD");
    expect(crow.negotiation_status).toBe("DRAFT");
    expect(crow.negotiation_round).toBe(0);
    expect(crow.provider_id).toBe("provider-1");
    expect(crow.customer_id).toBe("demander-1");
    expect(crow.amount).toBe(200);
    expect(crow.protocol_id).toBe("protocol_housekeeping");
    const terms = JSON.parse(String(crow.terms)) as { stages: Array<{ amountYuan: number }>; generatedBy: string };
    expect(terms.generatedBy).toBe("structured-fallback");
    expect(terms.stages).toHaveLength(2);
    expect(terms.stages[0].amountYuan + terms.stages[1].amountYuan).toBe(200);
    expect(milestoneRows).toHaveLength(1);
    const ms = milestoneRows[0] as Array<Record<string, unknown>>;
    expect(ms).toHaveLength(2);
    expect(ms[0].contract_id).toBe("c-1");
    expect(ms[0].status).toBe("PENDING");
  });
});

describe("POST assign · 模块2 双模报价", () => {
  it("B 模式单：直抢被拒 409 QUOTE_MODE_MULTI 且不写库", async () => {
    demandRow = { ...demandRow, protocol_id: "p-1", price: 200 };
    protoBiz = { quoteMode: "B" };
    mockAll();
    const res = await POST(makeReq());
    const json = (await res.json()) as { code: string };
    expect(res.status).toBe(409);
    expect(json.code).toBe("QUOTE_MODE_MULTI");
    expect(updateCalls).toBe(0);
    expect(contractRows).toHaveLength(0);
  });

  it("A2 带报价接单：合同金额=报价且置待确认态并留红绿 diff", async () => {
    demandRow = { ...demandRow, protocol_id: "p-1", price: 200 };
    protoBiz = { quoteMode: "A2", allowProviderQuote: true };
    mockAll();
    const res = await POST(makeReq({ quoteAmount: 150, quoteMessage: "含工具当日到" }));
    expect(res.status).toBe(200);
    expect(contractRows).toHaveLength(1);
    const crow = contractRows[0] as Record<string, unknown>;
    expect(crow.amount).toBe(150);
    expect(crow.negotiation_status).toBe("PENDING_COUNTERPARTY_CONFIRM");
    expect(crow.modified_by).toBe("provider-1");
    const diff = crow.terms_diff as Array<{ field: string; before: unknown; after: unknown }>;
    // 模块3 P0：字段名统一 amountYuan（与协商 diff/保持原约还原同口径），且报价即占第 1 轮
    expect(diff[0].field).toBe("amountYuan");
    expect(diff[0].before).toBe(200);
    expect(diff[0].after).toBe(150);
    expect(crow.negotiation_round).toBe(1);
  });

  it("非法报价金额 → 400 QUOTE_INVALID", async () => {
    const res = await POST(makeReq({ quoteAmount: -5 }));
    const json = (await res.json()) as { code: string };
    expect(res.status).toBe(400);
    expect(json.code).toBe("QUOTE_INVALID");
  });
});

describe("POST assign · 第2B刀信用底线", () => {
  it("credit_records.base_score=20（<30 低分池外）→ 403 CREDIT_SCORE_TOO_LOW 不写库", async () => {
    creditRowState = { base_score: 20 };
    mockAll();
    const res = await POST(makeReq());
    const json = (await res.json()) as { code?: string; reason?: string };
    expect(res.status).toBe(403);
    expect(json.code).toBe("CREDIT_SCORE_TOO_LOW");
    expect(json.reason).toContain("信用分");
    expect(updateCalls).toBe(0);
    expect(contractRows).toHaveLength(0);
  });

  it("credit_records.base_score=45（≥30）→ 放行 200", async () => {
    creditRowState = { base_score: 45 };
    mockAll();
    const res = await POST(makeReq());
    expect(res.status).toBe(200);
  });

  it("无 credit_records 行的新人 → 默认放行 200（不误伤）", async () => {
    creditRowState = null;
    mockAll();
    const res = await POST(makeReq());
    expect(res.status).toBe(200);
  });
});

describe("第2-3A刀 assign 养老陪伴/就医陪诊考核门", () => {
  const future = () => new Date(Date.now() + 30 * 86400_000).toISOString();
  const past = () => new Date(Date.now() - 86400_000).toISOString();
  const bothValid = () => [
    { qualification_type: "redline_quiz", verified: true, expires_at: future() },
    { qualification_type: "empathy_interview", verified: true, expires_at: future() },
  ];

  it("elder_companion 缺共情证 → 403 ONBOARDING_EXAM_REQUIRED 不写库", async () => {
    protoCategoryState = "居家轻养老陪伴";
    demandRow = { ...demandRow, protocol_id: "p-1", title: "陪老人聊天" };
    qualRowsState = [{ qualification_type: "redline_quiz", verified: true, expires_at: future() }];
    mockAll();
    const res = await POST(makeReq());
    const json = (await res.json()) as { code?: string; reason?: string };
    expect(res.status).toBe(403);
    expect(json.code).toBe("ONBOARDING_EXAM_REQUIRED");
    expect(json.reason).toContain("红线必考");
    expect(updateCalls).toBe(0);
  });

  it("care_companion 证已过期 → 403；双证齐全未过期 → 放行 200", async () => {
    protoCategoryState = "看护陪诊";
    demandRow = { ...demandRow, protocol_id: "p-1", title: "陪同就医" };
    qualRowsState = [
      { qualification_type: "redline_quiz", verified: true, expires_at: past() },
      { qualification_type: "empathy_interview", verified: true, expires_at: future() },
    ];
    mockAll();
    const expired = await POST(makeReq());
    expect(expired.status).toBe(403);
    expect(((await expired.json()) as { code?: string }).code).toBe("ONBOARDING_EXAM_REQUIRED");

    qualRowsState = bothValid();
    mockAll();
    const ok = await POST(makeReq());
    expect(ok.status).toBe(200);
  });

  it("非养老陪诊类目（家政保洁）无双证不受影响 → 200", async () => {
    protoCategoryState = "家政保洁";
    demandRow = { ...demandRow, protocol_id: "p-1", title: "保洁" };
    qualRowsState = [];
    mockAll();
    const res = await POST(makeReq());
    expect(res.status).toBe(200);
  });
});
