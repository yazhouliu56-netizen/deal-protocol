// @vitest-environment node
/** 模块2 大厅考卷：脱敏商圈/文本擦洗/真距离/纯线上/事前门禁信号/未登录 401。 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  demands: [] as Array<Record<string, unknown>>,
  protos: [] as Array<Record<string, unknown>>,
  profiles: [] as Array<Record<string, unknown>>,
  viewer: {} as Record<string, unknown>,
  booked: [] as Array<Record<string, unknown>>,
  waves: [] as Array<Record<string, unknown>>,
  groups: [] as Array<Record<string, unknown>>,
  blocks: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }, ...rest: unknown[]) => Promise<unknown>) =>
    async (req: Request, ...rest: unknown[]) => {
      const uid = req.headers.get("x-test-user");
      if (!uid) return { status: 401, json: async () => ({ error: "Unauthorized" }) };
      return fn(req, { id: uid }, ...rest);
    },
}));

/** 通用链替身：select/eq/in/not/order/limit 全自返；limit→demands 行（主查询）；直接 await→booked/profiles 列表；maybeSingle→viewer/protos 首行。 */
function makeChain(rows: unknown[], singleRow: unknown) {
  const c: Record<string, unknown> = {
    select: () => c,
    eq: () => c,
    neq: () => c,
    in: () => c,
    not: () => c,
    order: () => c,
    limit: async () => ({ data: rows, error: null }),
    maybeSingle: async () => ({ data: singleRow ?? rows[0] ?? null, error: null }),
    single: async () => ({ data: singleRow ?? rows[0] ?? null, error: null }),
    then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
      Promise.resolve({ data: rows, error: null }).then(res, rej),
  };
  return c;
}

const svcFrom = vi.fn((table: string) => {
  if (table === "demands") return makeChain(state.demands, null);
  if (table === "demand_dispatch_waves") return makeChain(state.waves, null);
  if (table === "account_groups") return makeChain(state.groups, null);
  if (table === "user_blocks") return makeChain(state.blocks, null);
  if (table === "protocols") return makeChain(state.protos, null);
  if (table === "profiles") {
    // viewer 查询走 eq+maybeSingle；需求方批量走 in+await 列表——用可区分的链
    const c = makeChain(state.profiles, state.viewer);
    return c;
  }
  throw new Error(`unexpected table ${table}`);
});
vi.mock("@/lib/supabase-client", () => ({ getServiceClient: () => ({ from: svcFrom }) }));

import { GET } from "./route";

const handler = GET as unknown as (req: Request) => Promise<{ status: number; json: () => Promise<Record<string, unknown>> }>;
function call(userId: string | null) {
  const headers: Record<string, string> = {};
  if (userId) headers["x-test-user"] = userId;
  return handler(new Request("http://localhost/api/demands/hall", { headers }));
}

beforeEach(() => {
  state.viewer = {
    latitude: 30.5728, longitude: 104.0668,
    verification_status: "approved", skills_gate: "OPEN",
    skills_risk_tier: "high", verification_certificates: [],
    skills: ["家电维修"],
  };
  state.booked = [];
  state.waves = [];
  state.groups = [];
  state.blocks = [];
  state.demands = [
    {
      id: "d1", title: "空调维修上门", description: "在幸福家园3号楼2单元802室，电话13800138000",
      status: "OPEN", price: 200, budget: null, demander_id: "a1", protocol_id: "p1",
      timeslot_start: "2026-12-20T09:00:00Z", created_at: "2026-12-12T10:00:00Z",
      latitude: 30.5828, longitude: 104.0668,
    },
  ];
  state.protos = [
    {
      id: "p1", risk_tier: "high", category: "家电维修",
      category_fields: {
        latitude: 30.5828, longitude: 104.0668,
        bizParams: {
          area: "幸福家园3号楼2单元802室",
          exactAddress: "幸福家园3号楼2单元802室",
          domainFocus: { scene: "家电维修", focusTags: ["完工对比照片"], guided: { contact: "13800138000" } },
        },
      },
    },
  ];
  state.profiles = [
    {
      id: "a1", name: "需求方甲", credit_score: 88, verification_status: "approved",
      avatar_preset: "lemon", verification_real_name: "需求方甲",
      phone: "13800138000", email: "a1@secret.test", balance: 777,
    },
  ];
});

describe("GET /api/demands/hall（模块2）", () => {
  it("成功：脱敏商圈+文本擦洗+真距离+门禁信号，精确门牌/联系方式绝不下发", async () => {
    const res = await call("user-b");
    expect(res.status).toBe(200);
    const j = (await res.json()) as {
      demands: Array<Record<string, unknown>>;
      viewerGate: Record<string, unknown>;
    };
    expect(j.demands).toHaveLength(1);
    const d = j.demands[0] as {
      area: string | null; description: string | null; distanceKm: number | null;
      riskHigh: boolean; matchLabel: string | null;
      focus: { values: string[] } | null;
      demander: Record<string, unknown> | null;
    };
    // 精确门牌与联系方式零泄漏（全响应序列化扫描）
    const raw = JSON.stringify(j);
    expect(raw).not.toContain("802室");
    expect(raw).not.toContain("3号楼");
    expect(raw).not.toContain("13800138000");
    expect(raw).not.toContain("exactAddress");
    expect(d.area).toContain("幸福家园");
    expect(d.description).not.toContain("802");
    // 距离真算：纬度差 0.01° ≈ 1.1km
    expect(d.distanceKm).toBeGreaterThan(0.5);
    expect(d.distanceKm).toBeLessThan(2);
    expect(d.riskHigh).toBe(true);
    expect(d.matchLabel).toBe("技能与距离高度匹配");
    // 需求方名片掩码且无 PII 键
    expect(d.demander?.displayName).toBe("需**");
    expect(Object.keys(d.demander ?? {})).not.toContain("phone");
    expect(Object.keys(d.demander ?? {})).not.toContain("balance");
    // 事前防呆：viewer 高敏无证
    expect((j.viewerGate as { highRiskNoCert?: boolean }).highRiskNoCert).toBe(true);
    expect((j.viewerGate as { verified?: boolean }).verified).toBe(true);
    expect((j.viewerGate as { hasLocation?: boolean }).hasLocation).toBe(true);
  });

  it("纯线上单：不限距离且 distanceKm 为 null", async () => {
    state.protos[0] = {
      ...(state.protos[0] as Record<string, unknown>),
      category_fields: { bizParams: { onlineOnly: true, quoteMode: "B" } },
    };
    state.demands[0] = { ...(state.demands[0] as Record<string, unknown>), latitude: null, longitude: null };
    const res = await call("user-b");
    const j = (await res.json()) as { demands: Array<Record<string, unknown>> };
    const d = j.demands[0] as { onlineOnly: boolean; distanceKm: number | null; quoteMode: string; area: string | null };
    expect(d.onlineOnly).toBe(true);
    expect(d.distanceKm).toBeNull();
    expect(d.quoteMode).toBe("B");
    expect(d.area).toBe("纯线上远程交付");
  });

  it("第 5 批真距离排序：服务端按精确距离升序（展示仍粗化 0.5km）", async () => {
    const base = state.demands[0] as Record<string, unknown>;
    state.demands = [
      { ...base, id: "d-far", latitude: 30.5828, longitude: 104.0668, timeslot_start: null, timeslot_end: null },
      { ...base, id: "d-near", latitude: 30.5738, longitude: 104.0668, timeslot_start: null, timeslot_end: null },
    ];
    const res = await call("user-b");
    expect(res.status).toBe(200);
    const j = (await res.json()) as { demands: Array<{ id: string; distanceKm: number | null }> };
    // 输入序为远在前；服务端真距离排序后近单在前（粗化展示：近 0km / 远 1km）
    expect(j.demands.map((d) => d.id)).toEqual(["d-near", "d-far"]);
    expect(j.demands[0].distanceKm).toBe(0);
    expect(j.demands[1].distanceKm).toBe(1);
  });

  it("未登录 401", async () => {
    const res = await call(null);
    expect(res.status).toBe(401);
  });

  it("第1B刀波次标记：wave1_sent 且本人在 wave1_ids → isWave1Candidate=true，未拒=false，且零泄漏候选 ID", async () => {
    state.waves = [{ demand_id: "d1", status: "wave1_sent", wave1_ids: ["user-b", "other-pro-1"], declined_ids: [] }];
    const res = await call("user-b");
    expect(res.status).toBe(200);
    const j = (await res.json()) as { demands: Array<Record<string, unknown>> };
    const d = j.demands[0] as { isWave1Candidate?: boolean; hasDeclinedWave1?: boolean };
    expect(d.isWave1Candidate).toBe(true);
    expect(d.hasDeclinedWave1).toBe(false);
    const raw = JSON.stringify(j);
    expect(raw).not.toContain("other-pro-1");
    expect(raw).not.toContain("wave1_ids");
    expect(raw).not.toContain("declined_ids");
  });

  it("第1B刀波次标记：本人在 declined_ids → hasDeclinedWave1=true", async () => {
    state.waves = [{ demand_id: "d1", status: "wave1_sent", wave1_ids: ["user-b"], declined_ids: ["user-b"] }];
    const res = await call("user-b");
    const j = (await res.json()) as { demands: Array<Record<string, unknown>> };
    const d = j.demands[0] as { isWave1Candidate?: boolean; hasDeclinedWave1?: boolean };
    expect(d.hasDeclinedWave1).toBe(true);
  });

  it("第1B刀波次标记隔离：非本人波次/波次已过/无波次行 → 双标记 false", async () => {
    state.waves = [{ demand_id: "d1", status: "wave2_sent", wave1_ids: ["someone-else"], declined_ids: ["someone-else"] }];
    const res = await call("user-b");
    const j = (await res.json()) as { demands: Array<Record<string, unknown>> };
    const d = j.demands[0] as { isWave1Candidate?: boolean; hasDeclinedWave1?: boolean };
    expect(d.isWave1Candidate).toBe(false);
    expect(d.hasDeclinedWave1).toBe(false);
    state.waves = [];
    const res2 = await call("user-b");
    const j2 = (await res2.json()) as { demands: Array<Record<string, unknown>> };
    const d2 = j2.demands[0] as { isWave1Candidate?: boolean; hasDeclinedWave1?: boolean };
    expect(d2.isWave1Candidate).toBe(false);
    expect(d2.hasDeclinedWave1).toBe(false);
  });

  it("第2A刀家庭禁忌：家庭单批量透出脱敏 householdTaboos，无家庭单为空数组且零 PII", async () => {
    state.groups = [{ id: "g1", shared_assets: { taboos: "忌油漆味；怕猫毛，电话13800138000" } }];
    state.demands[0].account_group_id = "g1";
    const res = await call("user-b");
    expect(res.status).toBe(200);
    const j = (await res.json()) as { demands: Array<Record<string, unknown>> };
    const d = j.demands[0] as { householdTaboos?: string[] };
    expect(d.householdTaboos).toEqual(["忌油漆味", "怕猫毛，电话138****8000"]);
    const raw = JSON.stringify(j);
    expect(raw).not.toContain("13800138000");
    expect(raw).not.toContain("shared_assets");
    // 无家庭归因 → 空数组
    delete state.demands[0].account_group_id;
    const res2 = await call("user-b");
    const j2 = (await res2.json()) as { demands: Array<Record<string, unknown>> };
    expect((j2.demands[0] as { householdTaboos?: string[] }).householdTaboos).toEqual([]);
  });

  it("第3B刀拉黑过滤：我拉黑的需求方需求被过滤，未拉黑的正常展示", async () => {
    state.demands.push({
      id: "d2", title: "日常保洁", description: "保洁", status: "OPEN", price: 150, budget: null,
      demander_id: "a2", protocol_id: "p1", timeslot_start: null, created_at: "2026-12-12T09:00:00Z",
      latitude: 30.5828, longitude: 104.0668,
    });
    state.blocks = [{ blocker_id: "user-b", blocked_id: "a1" }];
    const res = await call("user-b");
    expect(res.status).toBe(200);
    const j = (await res.json()) as { demands: Array<{ id: string }> };
    expect(j.demands.map((d) => d.id)).toEqual(["d2"]);
  });

  it("第3B刀拉黑过滤：对方拉黑我时其需求同样被过滤；无拉黑记录时全部展示", async () => {
    state.blocks = [{ blocker_id: "a1", blocked_id: "user-b" }];
    const res = await call("user-b");
    const j = (await res.json()) as { demands: Array<{ id: string }> };
    expect(j.demands).toHaveLength(0);

    state.blocks = [];
    const res2 = await call("user-b");
    const j2 = (await res2.json()) as { demands: Array<{ id: string }> };
    expect(j2.demands.map((d) => d.id)).toContain("d1");
  });
});
