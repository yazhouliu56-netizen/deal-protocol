import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/dispatch-wakeup", () => ({
  triggerDemandWakeup: vi.fn(),
}));

import {
  countActiveOnlineProviders,
  createDispatchWave,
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
