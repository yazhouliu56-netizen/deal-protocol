import { describe, it, expect, beforeEach } from "vitest";
import { sweepOvertimeStayAlerts } from "./overtime-stay-alert";

type Row = Record<string, unknown>;
const NOW = new Date("2026-12-20T12:00:00.000Z");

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
          if (f.op === "lte" && !(String(v ?? "") <= String(f.val))) return false;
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
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (c: string, v: unknown) => { filters.push({ col: c, op: "eq", val: v }); return b; },
      not: (c: string, _op: string, v: unknown) => { if (v === null) filters.push({ col: c, op: "notnull", val: null }); return b; },
      lte: (c: string, v: unknown) => { filters.push({ col: c, op: "lte", val: v }); return b; },
      order: (c: string, o: { ascending?: boolean }) => { orderCol = c; orderAsc = o?.ascending !== false; return b; },
      limit: (n: number) => { limitN = n; return b; },
      insert: (row: Row | Row[]) => { mode = "insert"; payload = row; return b; },
      maybeSingle: async () => ({ data: finishList(filtered())[0] ?? null, error: null }),
      single: async () => ({ data: finishList(filtered())[0] ?? null, error: null }),
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        if (mode === "insert") return Promise.resolve({ data: applyInsert(), error: null }).then(res, rej);
        return Promise.resolve({ data: finishList(filtered()), error: null }).then(res, rej);
      },
    };
    return b;
  };
  return { from: (t: string) => builder(t) } as never;
}

function baseStores(): Record<string, Row[]> {
  return {
    demands: [{
      id: "dem1", status: "STARTED", timeslot_end: "2026-12-20T10:30:00.000Z",
      protocol_id: "proto1", demander_id: "buyer1", customer_id: "buyer1", account_group_id: "fam1",
    }],
    contracts: [{
      id: "ct1", demand_id: "dem1", provider_id: "prov1", customer_id: "buyer1",
      paused_at: null, fund_status: "HELD", terms: "{}",
    }],
    protocols: [{ id: "proto1", category_fields: { bizParams: { onlineOnly: false } } }],
    evidence_log: [],
    notifications: [],
    group_members: [
      { group_id: "fam1", user_id: "buyer1", member_role: "elder_member" },
      { group_id: "fam1", user_id: "payer1", member_role: "payer_admin" },
      { group_id: "fam1", user_id: "owner1", member_role: "payer_admin" },
    ],
    account_groups: [{ id: "fam1", owner_user_id: "owner1" }],
  };
}

describe("第2-2B刀 异常超时未离场预警 sweep", () => {
  let stores: Record<string, Row[]>;
  beforeEach(() => { stores = baseStores(); });

  it("STARTED 超时 >60min 未暂停线下单 → 预警落库 + 通知买家/服务方/代付家属去重", async () => {
    const svc = makeSvc(stores);
    const r = await sweepOvertimeStayAlerts(svc, NOW);
    expect(r.alerted).toBe(1);
    expect(stores.evidence_log).toHaveLength(1);
    const ev = stores.evidence_log[0];
    expect(ev.event_type).toBe("overtime_stay_alert");
    expect(ev.order_id).toBeNull();
    expect((ev.payload as Row).contract_id).toBe("ct1");
    const ids = stores.notifications.map((n) => n.user_id).sort();
    expect(ids).toEqual(["buyer1", "owner1", "payer1", "prov1"]);
    expect(String(stores.notifications[0].content)).toContain("超过预计结束时间");
  });

  it("幂等：已有预警行则不再重复发送", async () => {
    stores.evidence_log = [{ event_type: "overtime_stay_alert", order_id: null, payload: { contract_id: "ct1" } }];
    const svc = makeSvc(stores);
    const r = await sweepOvertimeStayAlerts(svc, NOW);
    expect(r.alerted).toBe(0);
    expect(stores.evidence_log).toHaveLength(1);
    expect(stores.notifications).toHaveLength(0);
  });

  it("已暂停合同跳过", async () => {
    stores.contracts[0].paused_at = "2026-12-20T11:00:00.000Z";
    const svc = makeSvc(stores);
    const r = await sweepOvertimeStayAlerts(svc, NOW);
    expect(r.alerted).toBe(0);
    expect(stores.evidence_log).toHaveLength(0);
  });

  it("未满 60min / 无 timeslot_end / 纯线上 单跳过", async () => {
    const svc = makeSvc(stores);
    stores.demands[0].timeslot_end = "2026-12-20T11:30:00.000Z"; // 仅超 30min
    expect((await sweepOvertimeStayAlerts(svc, NOW)).alerted).toBe(0);
    stores.demands[0].timeslot_end = null;
    expect((await sweepOvertimeStayAlerts(svc, NOW)).alerted).toBe(0);
    stores.demands[0].timeslot_end = "2026-12-20T10:30:00.000Z";
    stores.protocols[0].category_fields = { bizParams: { onlineOnly: true } };
    expect((await sweepOvertimeStayAlerts(svc, NOW)).alerted).toBe(0);
    expect(stores.evidence_log).toHaveLength(0);
  });
});
