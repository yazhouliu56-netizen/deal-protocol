import { describe, it, expect, beforeEach } from "vitest";
import { sweepQualificationExpiry, sweepViolationSuspensions } from "./provider-compliance-sweep";

type Row = Record<string, unknown>;
const NOW = new Date("2026-12-20T12:00:00.000Z");
const iso = (d: Date) => d.toISOString();
const days = (base: Date, n: number) => new Date(base.getTime() + n * 86400_000);

function makeSvc(stores: Record<string, Row[]>) {
  let seq = 0;
  const builder = (table: string) => {
    const rows = (stores[table] ??= []);
    const filters: Array<{ col: string; op: string; val: unknown }> = [];
    let orderCol = "";
    let orderAsc = true;
    let limitN: number | null = null;
    let mode = "select";
    let payload: Row | Row[] | null = null;
    const matchVal = (r: Row, col: string): unknown => {
      if (col.startsWith("payload->>")) return (r.payload as Row | undefined)?.[col.slice("payload->>".length)];
      return r[col];
    };
    const filtered = () =>
      rows.filter((r) => {
        for (const f of filters) {
          const v = matchVal(r, f.col);
          if (f.op === "eq" && v !== f.val) return false;
          if (f.op === "notnull" && v == null) return false;
          if (f.op === "lt" && !(Number(v) < Number(f.val))) return false;
          if (f.op === "lte" && !(String(v ?? "") <= String(f.val))) return false;
          if (f.op === "gte" && !(String(v ?? "") >= String(f.val))) return false;
        }
        return true;
      });
    const finishList = (list: Row[]) => {
      let out = list;
      if (orderCol) out = [...out].sort((a, b) => {
        const c = String(a[orderCol] ?? "").localeCompare(String(b[orderCol] ?? ""));
        return orderAsc ? c : -c;
      });
      if (limitN !== null) out = out.slice(0, limitN);
      return out;
    };
    const applyInsert = () => {
      const list = Array.isArray(payload) ? payload : payload ? [payload] : [];
      const inserted = list.map((row) => {
        const full: Row = { id: `id-${++seq}`, created_at: new Date().toISOString(), ...row };
        rows.push(full);
        return full;
      });
      return inserted;
    };
    const applyUpdate = () => {
      const matched = filtered();
      for (const r of matched) Object.assign(r, payload ?? {});
      return matched;
    };
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (c: string, v: unknown) => { filters.push({ col: c, op: "eq", val: v }); return b; },
      not: (c: string, _op: string, v: unknown) => { if (v === null) filters.push({ col: c, op: "notnull", val: null }); return b; },
      lt: (c: string, v: unknown) => { filters.push({ col: c, op: "lt", val: v }); return b; },
      lte: (c: string, v: unknown) => { filters.push({ col: c, op: "lte", val: v }); return b; },
      gte: (c: string, v: unknown) => { filters.push({ col: c, op: "gte", val: v }); return b; },
      in: () => b,
      order: (c: string, o?: { ascending?: boolean }) => { orderCol = c; orderAsc = o?.ascending !== false; return b; },
      limit: (n: number) => { limitN = n; return b; },
      insert: (row: Row | Row[]) => { mode = "insert"; payload = row; return b; },
      update: (p: Row) => { mode = "update"; payload = p; return b; },
      maybeSingle: async () => {
        if (mode === "update") { applyUpdate(); return { data: null, error: null }; }
        return { data: finishList(filtered())[0] ?? null, error: null };
      },
      single: async () => {
        if (mode === "insert") return { data: applyInsert()[0] ?? null, error: null };
        if (mode === "update") return { data: finishList(applyUpdate())[0] ?? null, error: null };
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

function baseStores(): Record<string, Row[]> {
  return {
    provider_qualifications: [
      { id: "q-expired", user_id: "prov-expired", category: "general", qualification_type: "redline_quiz", verified: true, expires_at: iso(days(NOW, -1)), qualification_ref: "PASS:5/5" },
      { id: "q-soon", user_id: "prov-soon", category: "general", qualification_type: "police_clearance", verified: true, expires_at: iso(days(NOW, 10)), qualification_ref: "AI_VERIFIED" },
      { id: "q-fresh", user_id: "prov-fresh", category: "elder_care", qualification_type: "empathy_interview", verified: true, expires_at: iso(days(NOW, 300)), qualification_ref: "PASS:90" },
    ],
    evidence_log: [],
    notifications: [],
    credit_events: [],
    profiles: [
      { id: "prov-bad", is_online: true },
      { id: "prov-cum", is_online: true },
      { id: "prov-offline", is_online: false },
      { id: "prov-clean", is_online: true },
    ],
    provider_categories: [
      { user_id: "prov-bad", category: "家政保洁", is_online: true },
      { user_id: "prov-cum", category: "家政保洁", is_online: true },
      { user_id: "prov-offline", category: "家政保洁", is_online: false },
      { user_id: "prov-clean", category: "家政保洁", is_online: true },
    ],
  };
}

describe("第2-3B刀 sweepQualificationExpiry", () => {
  let stores: Record<string, Row[]>;
  beforeEach(() => { stores = baseStores(); });

  it("已过期 → verified:false + 留痕 + 通知；14 天内到期提醒一次且幂等不重发", async () => {
    const svc = makeSvc(stores);
    const r1 = await sweepQualificationExpiry(svc, NOW);
    expect(r1.expired).toBe(1);
    expect(r1.warned).toBe(1);

    const expiredRow = stores.provider_qualifications.find((q) => q.id === "q-expired");
    expect(expiredRow?.verified).toBe(false);
    const expiredEv = stores.evidence_log.find((e) => e.event_type === "qualification_expired");
    expect(expiredEv?.order_id).toBeNull();
    expect((expiredEv?.payload as Row).user_id).toBe("prov-expired");

    const expiredNotif = stores.notifications.find((n) => n.user_id === "prov-expired");
    expect(expiredNotif?.link_url).toBe("/workspace/skills");
    expect(String(expiredNotif?.content)).toContain("已过期");

    const warnNotif = stores.notifications.find((n) => n.user_id === "prov-soon");
    expect(String(warnNotif?.content)).toContain("过期");
    const warnCount1 = stores.notifications.filter((n) => n.user_id === "prov-soon").length;

    const r2 = await sweepQualificationExpiry(svc, NOW);
    expect(r2.expired).toBe(0);
    expect(r2.warned).toBe(0);
    expect(stores.notifications.filter((n) => n.user_id === "prov-soon")).toHaveLength(warnCount1);
    expect(stores.notifications.filter((n) => n.user_id === "prov-fresh")).toHaveLength(0);
  });
});

describe("第2-3B刀 sweepViolationSuspensions", () => {
  let stores: Record<string, Row[]>;
  beforeEach(() => {
    stores = baseStores();
    const ev = (user: string, delta: number, agoDays: number) => ({
      user_id: user, delta, created_at: iso(days(NOW, -agoDays)), dimension: "integrity", reason: "违约扣分",
    });
    stores.credit_events = [
      // prov-bad：近30天 3 次单次 ≤-5（另有 40 天前旧记录不计入窗口）
      ev("prov-bad", -10, 2), ev("prov-bad", -10, 10), ev("prov-bad", -5, 20), ev("prov-bad", -20, 40),
      // prov-cum：无单次 ≤-5 达3次，但累计 -30 触发
      ev("prov-cum", -4, 1), ev("prov-cum", -4, 3), ev("prov-cum", -4, 5), ev("prov-cum", -4, 7),
      ev("prov-cum", -4, 9), ev("prov-cum", -4, 11), ev("prov-cum", -4, 13), ev("prov-cum", -2, 15),
      // prov-offline：已离线不重复刷；prov-clean：仅小额扣分不触发
      ev("prov-offline", -20, 1), ev("prov-offline", -20, 2), ev("prov-offline", -20, 3),
      ev("prov-clean", -3, 1), ev("prov-clean", -3, 2),
    ];
  });

  it("近30天 3次严重扣分触发双表停单+透明台账+通知；累计-30同样触发", async () => {
    const svc = makeSvc(stores);
    const r = await sweepViolationSuspensions(svc, NOW);
    expect(r.suspended).toBe(2);

    expect(stores.profiles.find((p) => p.id === "prov-bad")?.is_online).toBe(false);
    expect(stores.provider_categories.find((p) => p.user_id === "prov-bad")?.is_online).toBe(false);
    expect(stores.profiles.find((p) => p.id === "prov-cum")?.is_online).toBe(false);

    const ev = stores.evidence_log.find((e) => e.event_type === "account_suspension" && (e.payload as Row).user_id === "prov-bad");
    expect(ev?.order_id).toBeNull();
    const payload = ev?.payload as Row;
    expect(payload.penalty_count).toBe(3);
    expect(payload.cumulative_delta).toBe(-25);
    expect(payload.window_days).toBe(30);
    expect(Array.isArray(payload.reasons)).toBe(true);

    const notif = stores.notifications.find((n) => n.user_id === "prov-bad");
    expect(notif?.link_url).toBe("/workspace/skills");
    expect(String(notif?.content)).toContain("3 次");
  });

  it("已停单/已离线账号不重复刷通知与台账", async () => {
    const svc = makeSvc(stores);
    const r1 = await sweepViolationSuspensions(svc, NOW);
    expect(r1.suspended).toBe(2);
    const notifCount = stores.notifications.length;
    const evCount = stores.evidence_log.length;

    const r2 = await sweepViolationSuspensions(svc, NOW);
    expect(r2.suspended).toBe(0);
    expect(stores.notifications).toHaveLength(notifCount);
    expect(stores.evidence_log).toHaveLength(evCount);
    expect(stores.notifications.filter((n) => n.user_id === "prov-offline")).toHaveLength(0);
    expect(stores.profiles.find((p) => p.id === "prov-clean")?.is_online).toBe(true);
  });
});
