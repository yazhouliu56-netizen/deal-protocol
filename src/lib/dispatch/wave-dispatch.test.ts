import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/dispatch-wakeup", () => ({
  triggerDemandWakeup: vi.fn(),
}));

import {
  countActiveOnlineProviders,
  createDispatchWave,
  dispatchMatchedWaves,
  maybeAdvanceWave2,
  recordDispatchDecline,
  sendWave2ForRow,
  sweepDueWaves,
  type WaveCandidateInfo,
} from "./wave-dispatch";

type Row = Record<string, unknown>;

function makeSvc(stores: Record<string, Row[]>) {
  let seq = 0;
  const builder = (table: string) => {
    const rows = (stores[table] ??= []);
    const eqs: Array<[string, unknown]> = [];
    const ltes: Array<[string, string]> = [];
    let inIds: unknown[] | null = null;
    let inCol = "";
    let mode = "select";
    let payload: Row | Row[] | null = null;
    let orderCol = "";
    let limitN: number | null = null;
    const filtered = () =>
      rows.filter((r) => {
        for (const [k, v] of eqs) if (r[k] !== v) return false;
        for (const [k, v] of ltes) if (!(String(r[k] ?? "") <= v)) return false;
        if (inIds) { if (!inIds.includes(r[inCol])) return false; }
        return true;
      });
    const applyUpdate = () => {
      const matched = filtered();
      for (const r of matched) Object.assign(r, payload ?? {});
      return matched;
    };
    const applyInsert = () => {
      const list = Array.isArray(payload) ? payload : payload ? [payload] : [];
      const inserted = list.map((row) => {
        const full: Row = {
          id: `id-${++seq}`,
          declined_ids: [],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          ...row,
        };
        rows.push(full);
        return full;
      });
      return inserted;
    };
    const finishList = (list: Row[]) => {
      let out = list;
      if (orderCol) out = [...out].sort((a, b) => String(a[orderCol] ?? "").localeCompare(String(b[orderCol] ?? "")));
      if (limitN !== null) out = out.slice(0, limitN);
      return out;
    };
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (c: string, v: unknown) => { eqs.push([c, v]); return b; },
      lte: (c: string, v: string) => { ltes.push([c, v]); return b; },
      in: (c: string, vals: unknown[]) => { inCol = c; inIds = vals; return b; },
      order: (c: string) => { orderCol = c; return b; },
      limit: (n: number) => { limitN = n; return b; },
      insert: (row: Row | Row[]) => { mode = "insert"; payload = row; return b; },
      update: (p: Row) => { mode = "update"; payload = p; return b; },
      maybeSingle: async () => {
        if (mode === "insert") return { data: applyInsert()[0] ?? null, error: null };
        if (mode === "update") return { data: applyUpdate()[0] ?? null, error: null };
        return { data: finishList(filtered())[0] ?? null, error: null };
      },
      single: async () => {
        if (mode === "insert") return { data: applyInsert()[0] ?? null, error: null };
        return { data: finishList(filtered())[0] ?? null, error: null };
      },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        if (mode === "insert") return Promise.resolve({ data: applyInsert(), error: null }).then(res, rej);
        if (mode === "update") return Promise.resolve({ data: applyUpdate(), error: null }).then(res, rej);
        return Promise.resolve({ data: finishList(filtered()), error: null }).then(res, rej);
      },
    };
    return b;
  };
  return { from: (t: string) => builder(t) } as never;
}

const info = (id: string): WaveCandidateInfo => ({ providerId: id, distanceM: 1000, skills: ["家政保洁"] });

function baseStores(): Record<string, Row[]> {
  return {
    demand_dispatch_waves: [],
    notifications: [],
    demands: [{ id: "dem1", status: "OPEN" }, { id: "dem2", status: "OPEN" }, { id: "dem3", status: "OPEN" }],
    profiles: [],
    provider_categories: [],
    metric_events: [],
  };
}

const wave2Notifs = (stores: Record<string, Row[]>) =>
  (stores.notifications ?? []).filter((n) => (n.metadata as { wave?: number } | undefined)?.wave === 2);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("第 5 批 wave-dispatch CAS 与提前推进", () => {
  it("落行 wave1_sent + due+60s；CAS 单次发送防重（二次 claim 恒空）", async () => {
    const stores = baseStores();
    const svc = makeSvc(stores);
    const row = await createDispatchWave(svc, {
      demandId: "dem1", protocolId: "proto1", title: "保洁单", isMultiQuote: false,
      wave1: [info("a"), info("b")], wave2: [info("c")],
      nowIso: "2026-12-20T12:00:00.000Z",
    });
    expect(row?.status).toBe("wave1_sent");
    expect(row?.wave2_due_at).toBe("2026-12-20T12:01:00.000Z");

    const first = await sendWave2ForRow(svc, row!);
    expect(first.sent).toBe(true);
    expect(wave2Notifs(stores)).toHaveLength(1);
    expect(wave2Notifs(stores)[0].user_id).toBe("c");

    const second = await sendWave2ForRow(svc, row!);
    expect(second.sent).toBe(false);
    expect(second.reason).toBe("already_claimed");
    expect(wave2Notifs(stores)).toHaveLength(1);
  });

  it("Top3 全拒 → maybeAdvance 立即提前推 wave2（不等 60s）", async () => {
    const stores = baseStores();
    const svc = makeSvc(stores);
    await createDispatchWave(svc, {
      demandId: "dem1", protocolId: "proto1", title: "保洁单", isMultiQuote: false,
      wave1: [info("a"), info("b")], wave2: [info("c")],
    });
    expect((await recordDispatchDecline(svc, "dem1", "a")).recorded).toBe(true);
    expect(await maybeAdvanceWave2(svc, "dem1")).toBe(false);
    expect((await recordDispatchDecline(svc, "dem1", "b")).recorded).toBe(true);
    expect(await maybeAdvanceWave2(svc, "dem1")).toBe(true);
    expect(wave2Notifs(stores)).toHaveLength(1);
    expect(stores.demand_dispatch_waves[0].status).toBe("wave2_sent");
    // 重放拒单幂等
    expect((await recordDispatchDecline(svc, "dem1", "a")).reason).toBe("already_declined");
  });

  it("部分拒单但剩余者在线 → 不提前推（等到期兜底）", async () => {
    const stores = baseStores();
    const nowIso = new Date().toISOString();
    stores.profiles = [{ id: "b", is_online: true, last_seen_at: nowIso }];
    stores.provider_categories = [{ user_id: "b", is_online: true }];
    const svc = makeSvc(stores);
    await createDispatchWave(svc, {
      demandId: "dem1", protocolId: "proto1", title: "保洁单", isMultiQuote: false,
      wave1: [info("a"), info("b")], wave2: [info("c")],
    });
    await recordDispatchDecline(svc, "dem1", "a");
    expect(await maybeAdvanceWave2(svc, "dem1")).toBe(false);
    expect(stores.demand_dispatch_waves[0].status).toBe("wave1_sent");
  });

  it("wave1 全离线（供给池下线）→ 提前推 wave2", async () => {
    const stores = baseStores();
    stores.provider_categories = [
      { user_id: "a", is_online: false },
      { user_id: "b", is_online: false },
    ];
    const svc = makeSvc(stores);
    await createDispatchWave(svc, {
      demandId: "dem1", protocolId: "proto1", title: "保洁单", isMultiQuote: false,
      wave1: [info("a"), info("b")], wave2: [info("c")],
    });
    expect(await maybeAdvanceWave2(svc, "dem1")).toBe(true);
    expect(wave2Notifs(stores)).toHaveLength(1);
  });

  it("cron 到期扫描重启兜底：到期行补推、未到期不推、重扫不重推", async () => {
    const stores = baseStores();
    const svc = makeSvc(stores);
    await createDispatchWave(svc, {
      demandId: "dem2", protocolId: "proto1", title: "到期单", isMultiQuote: false,
      wave1: [info("a")], wave2: [info("c")],
      nowIso: "2026-12-20T11:00:00.000Z",
    });
    await createDispatchWave(svc, {
      demandId: "dem3", protocolId: "proto1", title: "未到期单", isMultiQuote: false,
      wave1: [info("a")], wave2: [info("d")],
      nowIso: "2026-12-20T12:00:00.000Z",
    });
    const swept = await sweepDueWaves(svc, "2026-12-20T12:00:30.000Z");
    expect(swept).toEqual({ scanned: 1, sent: 1, skipped: 0 });
    expect(wave2Notifs(stores)).toHaveLength(1);
    // 模拟重启：新 svc 实例同库重扫，已发不再重推
    const svc2 = makeSvc(stores);
    const again = await sweepDueWaves(svc2, "2026-12-20T12:05:00.000Z");
    expect(again.sent).toBe(1); // dem3 此时到期补推
    expect(wave2Notifs(stores)).toHaveLength(2);
    const third = await sweepDueWaves(svc2, "2026-12-20T12:06:00.000Z");
    expect(third).toEqual({ scanned: 0, sent: 0, skipped: 0 });
  });

  it("countActiveOnlineProviders：双口径 + 心跳过期过滤", async () => {
    const stores = baseStores();
    const now = Date.parse("2026-12-20T12:00:00.000Z");
    stores.profiles = [
      { id: "fresh", is_online: true, last_seen_at: new Date(now - 60_000).toISOString() },
      { id: "stale", is_online: true, last_seen_at: new Date(now - 31 * 60_000).toISOString() },
      { id: "off", is_online: false, last_seen_at: new Date(now).toISOString() },
      { id: "pc-off", is_online: true, last_seen_at: new Date(now).toISOString() },
    ];
    stores.provider_categories = [
      { user_id: "fresh", is_online: true },
      { user_id: "stale", is_online: true },
      { user_id: "off", is_online: true },
      { user_id: "pc-off", is_online: false },
    ];
    const svc = makeSvc(stores);
    expect(await countActiveOnlineProviders(svc, ["fresh", "stale", "off", "pc-off"], now)).toBe(1);
  });
});

describe("第2-2A刀 收藏/家庭固定进波次（仅合格池内重排）", () => {
  function familiarStores(): Record<string, Row[]> {
    const nowIso = new Date().toISOString();
    return {
      demand_dispatch_waves: [],
      notifications: [],
      demands: [{ id: "dem1", status: "OPEN", demander_id: "buyer1", customer_id: "buyer1", account_group_id: "fam1" }],
      profiles: ["other1", "fav1", "other2", "fixed1", "other3", "a", "b", "c"].map((id) => ({ id, is_online: true, last_seen_at: nowIso })),
      provider_categories: ["other1", "fav1", "other2", "fixed1", "other3", "a", "b", "c"].map((user_id) => ({ user_id, is_online: true })),
      metric_events: [],
      household_fixed_providers: [{ group_id: "fam1", provider_id: "fixed1" }],
      favorite_providers: [{ user_id: "buyer1", provider_id: "fav1" }],
    };
  }

  it("家庭固定 > 个人收藏 > 原静态分序，截取 Wave1 Top3", async () => {
    const stores = familiarStores();
    const svc = makeSvc(stores);
    await dispatchMatchedWaves(svc, {
      demandId: "dem1", protocolId: "proto1", title: "保洁单", isMultiQuote: false,
      infos: [info("other1"), info("fav1"), info("other2"), info("fixed1"), info("other3")],
    });
    expect(stores.demand_dispatch_waves).toHaveLength(1);
    expect(stores.demand_dispatch_waves[0].wave1_ids).toEqual(["fixed1", "fav1", "other1"]);
    expect(stores.demand_dispatch_waves[0].wave2_ids).toEqual(["other2", "other3"]);
  });

  it("门禁外熟人绝不入池：固定/收藏者不在合格 infos 内则不出现（不绕过安全门）", async () => {
    const stores = familiarStores();
    (stores.household_fixed_providers[0] as Row).provider_id = "ghost-fixed";
    (stores.favorite_providers[0] as Row).provider_id = "ghost-fav";
    const svc = makeSvc(stores);
    await dispatchMatchedWaves(svc, {
      demandId: "dem1", protocolId: "proto1", title: "保洁单", isMultiQuote: false,
      infos: [info("a"), info("b"), info("c")],
    });
    expect(stores.demand_dispatch_waves[0].wave1_ids).toEqual(["a", "b", "c"]);
  });

  it("无家庭/无收藏异常时回落原顺序不阻断派单", async () => {
    const stores = familiarStores();
    stores.demands = [{ id: "dem1", status: "OPEN" }];
    stores.household_fixed_providers = [];
    stores.favorite_providers = [];
    const svc = makeSvc(stores);
    await dispatchMatchedWaves(svc, {
      demandId: "dem1", protocolId: "proto1", title: "保洁单", isMultiQuote: false,
      infos: [info("a"), info("b"), info("c"), info("other1")],
    });
    expect(stores.demand_dispatch_waves[0].wave1_ids).toEqual(["a", "b", "c"]);
  });
});

describe("第2-4A刀 波次同性别软加权（池内重排）", () => {
  function genderStores(homeRulesValue: string | null): Record<string, Row[]> {
    const nowIso = new Date().toISOString();
    const genderOf: Record<string, string> = {
      buyer1: "female", fixedOpp: "male", favOpp: "male", same1: "female", opp1: "male", same2: "female", opp2: "male",
    };
    const ids = Object.keys(genderOf);
    return {
      demand_dispatch_waves: [],
      notifications: [],
      demands: [{ id: "dem1", status: "OPEN", demander_id: "buyer1", customer_id: "buyer1", account_group_id: "fam1" }],
      protocols: [{
        id: "proto1",
        category_fields: homeRulesValue == null ? { bizParams: {} } : {
          bizParams: { domainFocus: { guided: [{ key: "home_rules", value: homeRulesValue }] } },
        },
      }],
      profiles: ids.map((id) => ({ id, is_online: true, last_seen_at: nowIso, verified_gender: genderOf[id] })),
      provider_categories: ids.map((user_id) => ({ user_id, is_online: true })),
      metric_events: [],
      household_fixed_providers: [{ group_id: "fam1", provider_id: "fixedOpp" }],
      favorite_providers: [{ user_id: "buyer1", provider_id: "favOpp" }],
    };
  }

  it("请求优先同性别：家庭固定 > 个人收藏 > 同性别 > 静态分序切 Wave1 Top3", async () => {
    const stores = genderStores("优先同性别服务者；家中有宠物");
    const svc = makeSvc(stores);
    await dispatchMatchedWaves(svc, {
      demandId: "dem1", protocolId: "proto1", title: "陪伴单", isMultiQuote: false,
      infos: [info("opp1"), info("same1"), info("opp2"), info("favOpp"), info("same2"), info("fixedOpp")],
    });
    expect(stores.demand_dispatch_waves[0].wave1_ids).toEqual(["fixedOpp", "favOpp", "same1"]);
    expect(stores.demand_dispatch_waves[0].wave2_ids).toEqual(["same2", "opp1", "opp2"]);
  });

  it("未请求同性别优先：不改序（仅固定/收藏软序）", async () => {
    const stores = genderStores("家中有宠物");
    const svc = makeSvc(stores);
    await dispatchMatchedWaves(svc, {
      demandId: "dem1", protocolId: "proto1", title: "保洁单", isMultiQuote: false,
      infos: [info("opp1"), info("same1"), info("opp2"), info("favOpp")],
    });
    expect(stores.demand_dispatch_waves[0].wave1_ids).toEqual(["favOpp", "opp1", "same1"]);
  });

  it("买家无性别或池内无同性别候选：优雅兜底不空单、回落原序", async () => {
    const stores = genderStores("优先同性别服务者");
    (stores.profiles.find((p) => p.id === "buyer1") as Row).verified_gender = null;
    const svc = makeSvc(stores);
    await dispatchMatchedWaves(svc, {
      demandId: "dem1", protocolId: "proto1", title: "保洁单", isMultiQuote: false,
      infos: [info("opp1"), info("same1"), info("opp2")],
    });
    expect(stores.demand_dispatch_waves[0].wave1_ids).toEqual(["opp1", "same1", "opp2"]);

    const stores2 = genderStores("优先同性别服务者");
    for (const p of stores2.profiles) if (p.id !== "buyer1") p.verified_gender = "male";
    const svc2 = makeSvc(stores2);
    await dispatchMatchedWaves(svc2, {
      demandId: "dem1", protocolId: "proto1", title: "保洁单", isMultiQuote: false,
      infos: [info("opp1"), info("opp2"), info("fixedOpp")],
    });
    // 无同性别在线候选：固定优先序不变且三人全进 Wave1（绝不死锁/空单）
    expect(stores2.demand_dispatch_waves[0].wave1_ids).toEqual(["fixedOpp", "opp1", "opp2"]);
  });

  it("池外同性别绝不入池；性别列缺失异常回落不阻断", async () => {
    const stores = genderStores("优先同性别服务者");
    // ghost-same 不在合格 infos 内（即便 profiles 有同性别行也不得引入）
    (stores.profiles as Row[]).push({ id: "ghost-same", is_online: true, verified_gender: "female" });
    const svc = makeSvc(stores);
    await dispatchMatchedWaves(svc, {
      demandId: "dem1", protocolId: "proto1", title: "保洁单", isMultiQuote: false,
      infos: [info("opp1"), info("opp2"), info("same1")],
    });
    expect(stores.demand_dispatch_waves[0].wave1_ids).toEqual(["same1", "opp1", "opp2"]);
    expect(JSON.stringify(stores.demand_dispatch_waves[0].wave1_ids)).not.toContain("ghost");

    const stores2 = genderStores("优先同性别服务者");
    for (const p of stores2.profiles) delete p.verified_gender;
    const svc2 = makeSvc(stores2);
    await dispatchMatchedWaves(svc2, {
      demandId: "dem1", protocolId: "proto1", title: "保洁单", isMultiQuote: false,
      infos: [info("opp1"), info("same1"), info("opp2")],
    });
    expect(stores2.demand_dispatch_waves[0].wave1_ids).toEqual(["opp1", "same1", "opp2"]);
  });
});

describe("第2切片 波次混合重排注入（同档生效/抛错回落/B路）", () => {
  function hybridStores(): Record<string, Row[]> {
    const nowIso = new Date().toISOString();
    const ids = ["other1", "fav1", "other2", "fixed1", "other3"];
    return {
      demand_dispatch_waves: [],
      notifications: [],
      demands: [{ id: "dem1", status: "OPEN", demander_id: "buyer1", customer_id: "buyer1", account_group_id: "fam1", title: "保洁单", description: "家里有猫" }],
      protocols: [{ id: "proto1", category_fields: { bizParams: {} } }],
      profiles: ids.map((id) => ({ id, is_online: true, last_seen_at: nowIso })),
      provider_categories: ids.map((user_id) => ({ user_id, is_online: true })),
      metric_events: [],
      household_fixed_providers: [{ group_id: "fam1", provider_id: "fixed1" }],
      favorite_providers: [{ user_id: "buyer1", provider_id: "fav1" }],
    };
  }

  it("注入重排仅同档生效：档位映射正确，固定/收藏守序，普通档按注入序切波", async () => {
    const stores = hybridStores();
    const svc = makeSvc(stores);
    let seenTiers: Record<string, number> = {};
    await dispatchMatchedWaves(svc, {
      demandId: "dem1", protocolId: "proto1", title: "保洁单", isMultiQuote: false,
      infos: [info("other1"), info("fav1"), info("other2"), info("fixed1"), info("other3")],
      rerankHybrid: async (req) => {
        seenTiers = Object.fromEntries(req.candidates.map((c) => [c.providerId, c.tier]));
        return ["fixed1", "fav1", "other3", "other2", "other1"].map((providerId) => ({ providerId }));
      },
    });
    expect(seenTiers).toMatchObject({ fixed1: 3, fav1: 2, other1: 0, other2: 0, other3: 0 });
    expect(stores.demand_dispatch_waves[0].wave1_ids).toEqual(["fixed1", "fav1", "other3"]);
    expect(stores.demand_dispatch_waves[0].wave2_ids).toEqual(["other2", "other1"]);
  });

  it("B 单注入重排后截取 Top8 推送", async () => {
    const stores = hybridStores();
    const svc = makeSvc(stores);
    const ids = ["b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9"];
    await dispatchMatchedWaves(svc, {
      demandId: "dem1", protocolId: "proto1", title: "报价单", isMultiQuote: true,
      infos: ids.map(info),
      rerankHybrid: async (req) => [...req.candidates].reverse().map((c) => ({ providerId: c.providerId })),
    });
    expect((stores.notifications ?? []).map((n) => n.user_id)).toEqual(["b9", "b8", "b7", "b6", "b5", "b4", "b3", "b2"]);
  });

  it("注入抛错回落原四档序且照常落行", async () => {
    const stores = hybridStores();
    const svc = makeSvc(stores);
    await dispatchMatchedWaves(svc, {
      demandId: "dem1", protocolId: "proto1", title: "保洁单", isMultiQuote: false,
      infos: [info("other1"), info("fav1"), info("other2"), info("fixed1"), info("other3")],
      rerankHybrid: async () => { throw new Error("rerank boom"); },
    });
    expect(stores.demand_dispatch_waves).toHaveLength(1);
    expect(stores.demand_dispatch_waves[0].wave1_ids).toEqual(["fixed1", "fav1", "other1"]);
  });
});
