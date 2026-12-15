import { describe, expect, it } from "vitest";
import { archiveEntryFor, sweepMaintenanceReminders } from "./service-archive";

type Row = Record<string, unknown>;

function fakeSvc(tables: Record<string, Row[]>) {
  let seq = 0;
  const svc = {
    from: (table: string) => {
      let mode: "select" | "insert" = "select";
      let payload: Row | Row[] | null = null;
      const eqs: Array<[string, unknown]> = [];
      const ins: Array<[string, unknown[]]> = [];
      const gtes: Array<[string, string]> = [];
      const b: Record<string, unknown> = {
        select: () => b,
        insert: (row: Row | Row[]) => { mode = "insert"; payload = row; return b; },
        eq: (c: string, v: unknown) => { eqs.push([c, v]); return b; },
        in: (c: string, v: unknown[]) => { ins.push([c, v]); return b; },
        gte: (c: string, v: string) => { gtes.push([c, v]); return b; },
        order: () => b,
        limit: () => b,
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          if (mode === "insert") {
            const arr = Array.isArray(payload) ? payload : [payload ?? {}];
            const inserted = arr.map((r) => ({ id: `id-${++seq}`, ...r }));
            (tables[table] ??= []).push(...(inserted as Row[]));
            return Promise.resolve({ data: inserted, error: null }).then(res, rej);
          }
          let rows = [...(tables[table] ?? [])];
          for (const [c, v] of eqs) rows = rows.filter((r) => r[c] === v);
          for (const [c, vs] of ins) rows = rows.filter((r) => vs.includes(r[c] as never));
          for (const [c, v] of gtes) rows = rows.filter((r) => String(r[c] ?? "") >= v);
          return Promise.resolve({ data: rows, error: null }).then(res, rej);
        },
      };
      return b;
    },
  };
  return { svc: svc as never, tables };
}

const NOW = Date.parse("2026-12-15T00:00:00.000Z");
const cycles = new Map([["housekeeping-v1", 30], ["errand-v1", 0]]);

describe("批18 服务档案周期计算", () => {
  it("到期判定：满周期且未关闭才 due；已关闭不亮", () => {
    const c = {
      id: "c1", ammo_id: "housekeeping-v1", settled_at: "2026-11-14T00:00:00.000Z",
      warranty_expires_at: null, terms: { category: "家政保洁", warrantyDays: 7 }, provider_id: "p1",
    };
    const due = archiveEntryFor(c, cycles, new Set(), "王师傅", NOW);
    expect(due.daysSince).toBe(31);
    expect(due.due).toBe(true);
    expect(due.nextSuggestedAt).toBe("2026-12-14T00:00:00.000Z");
    expect(due.warrantyState).toBe("expired");
    const dismissed = archiveEntryFor(c, cycles, new Set(["c1"]), "王师傅", NOW);
    expect(dismissed.due).toBe(false);
    expect(dismissed.dismissed).toBe(true);
  });

  it("未满周期不 due；零周期品类永不 due", () => {
    const fresh = archiveEntryFor(
      { id: "c2", ammo_id: "housekeeping-v1", settled_at: "2026-12-10T00:00:00.000Z", warranty_expires_at: null, terms: { category: "家政保洁" }, provider_id: "p1" },
      cycles, new Set(), "王师傅", NOW,
    );
    expect(fresh.due).toBe(false);
    const errand = archiveEntryFor(
      { id: "c3", ammo_id: "errand-v1", settled_at: "2026-10-01T00:00:00.000Z", warranty_expires_at: null, terms: { category: "同城跑腿" }, provider_id: "p1" },
      cycles, new Set(), "王师傅", NOW,
    );
    expect(errand.cycleDays).toBe(0);
    expect(errand.due).toBe(false);
    expect(errand.warrantyState).toBe("none");
  });

  it("唤醒巡检幂等：每合同至多发1次，第二轮零新增", async () => {
    const { svc, tables } = fakeSvc({
      ammo_templates: [{ ammo_id: "housekeeping-v1", pricing_config: { maintenanceCycleDays: 30 }, enabled: true }],
      contracts: [{
        id: "c1", customer_id: "u1", ammo_id: "housekeeping-v1", fund_status: "SETTLED",
        settled_at: "2026-11-14T00:00:00.000Z", warranty_expires_at: null, terms: { category: "家政保洁" },
      }],
      maintenance_reminders: [],
      notifications: [],
    });
    const first = await sweepMaintenanceReminders(svc, new Date(NOW));
    expect(first).toBe(1);
    const second = await sweepMaintenanceReminders(svc, new Date(NOW));
    expect(second).toBe(0);
    expect((tables.maintenance_reminders as Row[]).length).toBe(1);
    expect((tables.notifications as Row[]).length).toBe(1);
  });
});
