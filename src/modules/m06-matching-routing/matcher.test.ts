import { beforeEach, describe, expect, it, vi } from "vitest";

interface CandRow { provider_id: string; distance_m: number; skills: string[]; is_online: boolean }

const state = vi.hoisted(() => ({
  rows: {} as Record<string, Array<Record<string, unknown>>>,
  credits: {} as Record<string, { baseScore: number; categoryScore: number; baseTotalDeals: number }>,
  matchNearby: async () => [] as CandRow[],
  semanticCalls: 0,
  categoryConfig: null as Record<string, unknown> | null,
  radiiTried: [] as number[],
}));

function makeBuilder(table: string) {
  const eqs: Record<string, unknown> = {};
  let mode = "select";
  let payload: Record<string, unknown> | Record<string, unknown>[] | null = null;
  const rowsFor = () =>
    ((state.rows[table] ?? []) as Array<Record<string, unknown>>).filter((r) =>
      Object.entries(eqs).every(([k, v]) => r[k] === v),
    );
  const b: Record<string, unknown> = {
    select: () => b,
    eq: (k: string, v: unknown) => { eqs[k] = v; return b; },
    in: () => b,
    gte: () => b,
    order: () => b,
    limit: () => b,
    update: (p: Record<string, unknown>) => { mode = "update"; payload = p; return b; },
    insert: (row: Record<string, unknown> | Record<string, unknown>[]) => {
      mode = "insert"; payload = row;
      (state.rows[table] ??= []).push(...(Array.isArray(row) ? row : [row]));
      return b;
    },
    maybeSingle: async () => ({ data: rowsFor()[0] ?? null, error: null }),
    single: async () => ({ data: rowsFor()[0] ?? null, error: null }),
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
      if (mode === "update") {
        const matched = rowsFor();
        for (const r of matched) Object.assign(r, payload ?? {});
        return Promise.resolve({ data: matched, error: null }).then(res, rej);
      }
      if (mode === "insert") {
        return Promise.resolve({ data: Array.isArray(payload) ? payload : payload ? [payload] : [], error: null }).then(res, rej);
      }
      return Promise.resolve({ data: rowsFor(), error: null }).then(res, rej);
    },
  };
  return b;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (t: string) => makeBuilder(t) }),
  getSupabase: () => ({ from: (t: string) => makeBuilder(t) }),
}));
vi.mock("@/modules/m05-geo-index/geo-service", () => ({
  matchNearby: async (input: { radiusKm: number }) => {
    state.radiiTried.push(input.radiusKm);
    return state.matchNearby();
  },
}));
vi.mock("@/modules/m03-category-config/category-loader", () => ({
  getCategoryConfig: async () => state.categoryConfig,
}));
vi.mock("@/modules/m07-credit/credit-engine", () => ({
  getCreditScore: async (uid: string) =>
    state.credits[uid] ?? { baseScore: 0, categoryScore: 0, baseTotalDeals: 0 },
  getNewbornProtectionFactor: (n: number) => (n >= 10 ? 1 : Math.max(1, 1.3 - n * 0.03)),
  getWeekendMultiplier: () => 1,
}));
vi.mock("@/lib/matching/objective-rate", () => ({
  getObjectiveRates: async () => new Map(),
}));
vi.mock("@/lib/matching/bayesian-tier", () => ({
  getBayesianTiers: async () => new Map(),
}));
vi.mock("@/lib/semantic-matcher", () => ({
  getCachedSemanticScore: vi.fn(async () => { state.semanticCalls += 1; return 100; }),
}));

import {
  deterministicMatchFactor,
  isInQuietWindow,
  isProviderStale,
  newcomerCombinedFactor,
  overloadFactor,
  parseQuietWindow,
  preferenceRejectReason,
  providerHeartbeatWindowMs,
  recentWinCoolFactor,
  routeProtocol,
  staticMatchScore,
} from "./matcher";

describe("批11 matcher 纯函数：静默窗/过载/连中冷却/偏好/新算分", () => {
  it("quiet window 跨夜正确（23:00-07:00）", () => {
    expect(parseQuietWindow("23:00-07:00")).toEqual({ startMin: 1380, endMin: 420 });
    expect(isInQuietWindow(new Date(2026, 0, 1, 23, 30), "23:00-07:00")).toBe(true);
    expect(isInQuietWindow(new Date(2026, 0, 1, 3, 0), "23:00-07:00")).toBe(true);
    expect(isInQuietWindow(new Date(2026, 0, 1, 12, 0), "23:00-07:00")).toBe(false);
    expect(isInQuietWindow(new Date(2026, 0, 1, 7, 0), "23:00-07:00")).toBe(false);
    expect(isInQuietWindow(new Date(2026, 0, 1, 10, 0), "09:00-11:00")).toBe(true);
    expect(isInQuietWindow(new Date(2026, 0, 1, 10, 0), "garbage")).toBe(false);
  });

  it("overloadFactor：0-1 单全额，2 单降权，3-4 大降，>=5 出局", () => {
    expect(overloadFactor(0)).toBe(1);
    expect(overloadFactor(1)).toBe(1);
    expect(overloadFactor(2)).toBe(0.6);
    expect(overloadFactor(3)).toBe(0.35);
    expect(overloadFactor(5)).toBe(0);
  });

  it("recentWinCoolFactor：<3 全额，3-4 温和，>=5 更低", () => {
    expect(recentWinCoolFactor(2)).toBe(1);
    expect(recentWinCoolFactor(3)).toBe(0.8);
    expect(recentWinCoolFactor(6)).toBe(0.65);
  });

  it("preferenceRejectReason 逐项生效", () => {
    const now = new Date(2026, 0, 1, 12, 0);
    const base = { distanceM: 4000, demandPriceYuan: 200, now, demandHaystack: "日常保洁 保洁", providerSkills: ["日常保洁"] };
    expect(preferenceRejectReason({ isOnline: false }, base)).toBe("offline");
    expect(preferenceRejectReason({ acceptRadiusKm: 3 }, base)).toBe("beyond_radius");
    expect(preferenceRejectReason({ acceptRadiusKm: 5 }, base)).toBeNull();
    expect(preferenceRejectReason({ acceptRadiusKm: 0 }, base)).toBeNull();
    expect(preferenceRejectReason({ minBudgetYuan: 300 }, base)).toBe("below_min_budget");
    expect(preferenceRejectReason({ quietHours: "11:00-13:00" }, base)).toBe("quiet_hours");
    expect(preferenceRejectReason({ preferredOnly: true, skills: ["家电维修"] }, base)).toBe("not_preferred_category");
    expect(preferenceRejectReason({ preferredOnly: true, skills: ["日常保洁"] }, base)).toBeNull();
    expect(preferenceRejectReason({}, base)).toBeNull();
  });

  it("批13 心跳过期过滤：在线但超时窗未续期 → offline；窗内/无心跳值 → 放行", () => {
    const now = new Date(2026, 0, 1, 12, 0);
    const base = { distanceM: 1000, demandPriceYuan: 200, now, demandHaystack: "日常保洁", providerSkills: [] };
    const staleIso = new Date(now.getTime() - 31 * 60_000).toISOString();
    const freshIso = new Date(now.getTime() - 5 * 60_000).toISOString();
    expect(preferenceRejectReason({ isOnline: true, lastSeenAt: staleIso }, base)).toBe("offline");
    expect(preferenceRejectReason({ isOnline: true, lastSeenAt: freshIso }, base)).toBeNull();
    // 存量兼容：lastSeenAt 缺失/非法不判过期（未迁移环境不误伤）
    expect(preferenceRejectReason({ isOnline: true, lastSeenAt: null }, base)).toBeNull();
    expect(preferenceRejectReason({ isOnline: true, lastSeenAt: "garbage" }, base)).toBeNull();
    expect(isProviderStale(staleIso, now.getTime(), providerHeartbeatWindowMs("30"))).toBe(true);
    expect(isProviderStale(freshIso, now.getTime(), providerHeartbeatWindowMs("30"))).toBe(false);
    expect(providerHeartbeatWindowMs("45")).toBe(45 * 60_000);
    expect(providerHeartbeatWindowMs("bad")).toBe(30 * 60_000);
    expect(providerHeartbeatWindowMs(null)).toBe(30 * 60_000);
  });

  it("staticMatchScore：距离权重显著（5km 差距超过 10 信用分差距的旧碾压）", () => {
    const nearLow = staticMatchScore(60, 1, 500, 0.5);
    const farHigh = staticMatchScore(70, 1, 20000, 0.5);
    expect(nearLow).toBeGreaterThan(farHigh);
    // 同信用同距离：履约率 100% vs 0% 差 150 分
    expect(staticMatchScore(80, 1, 3000, 1) - staticMatchScore(80, 1, 3000, 0)).toBe(150);
  });
});

describe("第 5 批 确定性综合因子与新人组合乘数", () => {
  it("newcomerCombinedFactor：<3 单组合乘数恒 ≥1.0（旧冷启动×0.5净 0.62 已修复）", () => {
    expect(newcomerCombinedFactor(0)).toBeCloseTo(1.3, 5);
    expect(newcomerCombinedFactor(1)).toBeCloseTo(1.27, 5);
    expect(newcomerCombinedFactor(2)).toBeCloseTo(1.24, 5);
    for (const n of [0, 1, 2, 3, 5, 10, 20]) {
      expect(newcomerCombinedFactor(n)).toBeGreaterThanOrEqual(1);
    }
  });

  it("deterministicMatchFactor：近/专长/高履约/新鲜心跳/低在手 各维单调加分", () => {
    const now = Date.parse("2026-12-20T12:00:00.000Z");
    const base = { skillOverlapCount: 0, objectiveRate: 0.5, lastSeenAt: null, activeCount: 2, nowMs: now };
    const near = deterministicMatchFactor({ ...base, distanceM: 1000 });
    const far = deterministicMatchFactor({ ...base, distanceM: 15000 });
    expect(near).toBeGreaterThan(far);
    const skilled = deterministicMatchFactor({ ...base, distanceM: 1000, skillOverlapCount: 3 });
    expect(skilled).toBeGreaterThan(near);
    const perf = deterministicMatchFactor({ ...base, distanceM: 1000, objectiveRate: 1 });
    expect(perf).toBeGreaterThan(near);
    const fresh = deterministicMatchFactor({ ...base, distanceM: 1000, lastSeenAt: new Date(now - 60_000).toISOString() });
    expect(fresh).toBeGreaterThan(near);
    const idle = deterministicMatchFactor({ ...base, distanceM: 1000, activeCount: 0 });
    expect(idle).toBeGreaterThan(near);
  });
});

const cand = (id: string, distanceM = 1000): CandRow => ({
  provider_id: id, distance_m: distanceM, skills: ["家政保洁"], is_online: true,
});

function seedState() {
  state.rows = {
    demands: [{ id: "dem1", protocol_id: "proto1", price: 200, budget: null, title: "日常保洁", demander_id: "cust1" }],
    protocols: [{ id: "proto1", core_fields: {}, category_fields: {} }],
    profiles: [],
    provider_wallets: [],
    contracts: [],
    credit_records: [],
    provider_qualifications: [],
    evidence_log: [],
    admin_tasks: [],
    ammo_templates: [],
    demand_customizations: [],
  };
  state.credits = {};
  state.semanticCalls = 0;
  state.radiiTried = [];
  state.categoryConfig = {
    id: "cfg1", category: "家政保洁", response_mode: "grab_first", risk_tier: "low",
    schema_json: {}, entry_requirements: { qualification: ["certA"] }, safety_requirements: null,
    enabled: true, version: 1,
  };
}

describe("第 5 批 routeProtocol 扩圈与降级池资质门", () => {
  beforeEach(() => seedState());

  it("5km 过滤后为空 → 自动扩至 10km 命中合格者（不再堵死首圈）", async () => {
    state.credits = {
      a: { baseScore: 20, categoryScore: 50, baseTotalDeals: 5 },
      b: { baseScore: 80, categoryScore: 50, baseTotalDeals: 5 },
    };
    state.rows.provider_qualifications = [
      { user_id: "b", category: "家政保洁", qualification_type: "certA", verified: true },
    ];
    state.matchNearby = async () => {
      const r = state.radiiTried[state.radiiTried.length - 1] ?? 5;
      return r <= 5 ? [cand("a")] : [cand("a"), cand("b", 2000)];
    };
    const result = await routeProtocol({ protocolId: "proto1", latitude: 30.57, longitude: 104.06, category: "家政保洁" });
    expect(result.candidateIds).toContain("b");
    expect(state.radiiTried).toContain(10);
    // 串行语义 LLM 已彻底切断：全程零调用
    expect(state.semanticCalls).toBe(0);
  });

  it("降级池守资质门：信用达降级线但无 verified 资质者不得被强推", async () => {
    state.credits = {
      a: { baseScore: 40, categoryScore: 50, baseTotalDeals: 5 },
      b: { baseScore: 40, categoryScore: 50, baseTotalDeals: 5 },
    };
    state.rows.provider_qualifications = [
      { user_id: "b", category: "家政保洁", qualification_type: "certA", verified: true },
    ];
    state.matchNearby = async () => [cand("a"), cand("b", 2000)];
    const result = await routeProtocol({ protocolId: "proto1", latitude: 30.57, longitude: 104.06, category: "家政保洁" });
    // 两人皆 < 主池 50 分进降级池：a 无资质被拦，b 有 verified 放行
    expect(result.candidateIds).toEqual(["b"]);
    expect(state.semanticCalls).toBe(0);
  });
});
