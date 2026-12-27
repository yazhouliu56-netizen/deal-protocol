import { describe, expect, it } from "vitest";
import {
  consumeRescheduleWaiverCard,
  ensureMonthlyFeeWaiverVoucher,
  grantActivationPerks,
  loadEffectiveMembership,
} from "./service";

type Row = Record<string, unknown>;
type Filter = { col: string; op: "eq" | "in" | "is" | "gt" | "not_is"; val: unknown };

function makeSvc(seed: Record<string, Row[]>) {
  const stores: Record<string, Row[]> = {};
  for (const [k, v] of Object.entries(seed)) stores[k] = v.map((r) => ({ ...r }));
  let seq = 0;
  const applyFilters = (rows: Row[], filters: Filter[]): Row[] =>
    rows.filter((r) =>
      filters.every((f) => {
        if (f.op === "eq") return r[f.col] === f.val;
        if (f.op === "in") return (f.val as unknown[]).includes(r[f.col]);
        if (f.op === "is") return (r[f.col] ?? null) === f.val;
        if (f.op === "gt") return String(r[f.col] ?? "") > String(f.val);
        if (f.op === "not_is") return r[f.col] != null;
        return true;
      }),
    );
  const svc = {
    from: (table: string) => {
      let mode: "select" | "insert" | "update" | "delete" | "upsert" = "select";
      let payload: Row | Row[] | null = null;
      let headCount = false;
      let limitN: number | null = null;
      const filters: Filter[] = [];
      const doInsert = (rowsToInsert: Row[]): Row[] => {
        const inserted = rowsToInsert.map((r) => ({ id: `id-${++seq}`, ...r }));
        (stores[table] ??= []).push(...inserted);
        return inserted;
      };
      const filtered = () => applyFilters([...(stores[table] ?? [])], filters);
      const execThen = () => {
        if (mode === "insert") return { data: doInsert(Array.isArray(payload) ? payload : [payload ?? {}]), error: null };
        if (mode === "update") {
          const rows = filtered();
          for (const row of rows) Object.assign(row, payload ?? {});
          return { data: rows, error: null };
        }
        if (mode === "delete") {
          const doomed = new Set(filtered());
          stores[table] = (stores[table] ?? []).filter((r) => !doomed.has(r));
          return { data: null, error: null };
        }
        const rows = filtered();
        if (headCount) return { data: null, count: rows.length, error: null };
        return { data: limitN != null ? rows.slice(0, limitN) : rows, error: null };
      };
      const b: Record<string, unknown> = {
        select: (_cols?: unknown, opts?: { count?: string; head?: boolean }) => {
          if (opts?.head) headCount = true;
          return b;
        },
        insert: (row: Row | Row[]) => {
          mode = "insert";
          payload = row;
          return b;
        },
        upsert: (row: Row | Row[]) => {
          mode = "insert";
          payload = row;
          return b;
        },
        update: (row: Row) => {
          mode = "update";
          payload = row;
          return b;
        },
        delete: () => {
          mode = "delete";
          return b;
        },
        eq: (c: string, v: unknown) => {
          filters.push({ col: c, op: "eq", val: v });
          return b;
        },
        in: (c: string, v: unknown) => {
          filters.push({ col: c, op: "in", val: v });
          return b;
        },
        is: (c: string, v: unknown) => {
          filters.push({ col: c, op: "is", val: v });
          return b;
        },
        not: (c: string) => {
          filters.push({ col: c, op: "not_is", val: null });
          return b;
        },
        gt: (c: string, v: unknown) => {
          filters.push({ col: c, op: "gt", val: v });
          return b;
        },
        order: () => b,
        limit: (n: number) => {
          limitN = n;
          return b;
        },
        single: async () => {
          if (mode === "insert") {
            const inserted = doInsert(Array.isArray(payload) ? payload : [payload ?? {}]);
            return { data: inserted[0], error: null };
          }
          if (mode === "update") {
            const res = execThen();
            const rows = res.data as Row[];
            if (!rows || rows.length === 0) return { data: null, error: { message: "no rows", code: "PGRST116" } };
            return { data: rows[0], error: null };
          }
          const rows = filtered();
          if (rows.length !== 1) return { data: null, error: { message: "single mismatch", code: "PGRST116" } };
          return { data: rows[0], error: null };
        },
        maybeSingle: async () => {
          if (mode === "insert") {
            const inserted = doInsert(Array.isArray(payload) ? payload : [payload ?? {}]);
            return { data: inserted[0] ?? null, error: null };
          }
          return { data: filtered()[0] ?? null, error: null };
        },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(execThen()).then(res, rej),
      };
      return b;
    },
  };
  return { svc: svc as never, stores };
}

const NOW = Date.parse("2026-12-27T00:00:00.000Z");
const membershipRow = (user_id: string, extra: Row = {}) => ({
  user_id,
  plan_code: "super",
  status: "active",
  started_at: "2026-12-10T00:00:00.000Z",
  expires_at: "2027-01-09T00:00:00.000Z",
  monthly_commission_saved_yuan: 30,
  monthly_free_posts_used: 1,
  monthly_buddy_free_used: 0,
  account_group_id: "g1",
  ...extra,
});
const gm = (user_id: string) => ({ id: `gm-${user_id}`, group_id: "g1", user_id, member_role: "elder_member", joined_at: "2026-12-01T00:00:00.000Z" });

describe("批20 会员全家继承与礼包", () => {
  it("一人开通全家继承：无本人卡的成员解析到组内持卡人行（计数归持卡人）", async () => {
    const { svc } = makeSvc({
      user_memberships: [membershipRow("holder")],
      group_members: [gm("holder"), gm("member1")],
      user_vouchers: [],
    });
    const eff = await loadEffectiveMembership(svc, "member1", { accountGroupId: "g1", nowMs: NOW });
    expect(eff.view.active).toBe(true);
    expect(eff.inherited).toBe(true);
    expect(eff.holderUserId).toBe("holder");
    expect(eff.view.monthlyCommissionSavedYuan).toBe(30);

    const solo = await loadEffectiveMembership(svc, "outsider", { nowMs: NOW });
    expect(solo.view.active).toBe(false);
    expect(solo.inherited).toBe(false);
  });

  it("开通礼包：4 张豁免卡 + 当月 100% 免服务费券；同参重发幂等不重发", async () => {
    const { svc, stores } = makeSvc({
      user_memberships: [membershipRow("holder")],
      group_members: [gm("holder")],
      user_vouchers: [],
    });
    const perks = await grantActivationPerks(svc, "holder", NOW);
    expect(perks.cardsGranted).toBe(4);
    expect(perks.feeWaiver.granted).toBe(true);
    expect(perks.feeWaiver.discountPct).toBe(100);
    expect(stores.user_vouchers).toHaveLength(5);
    const cards = stores.user_vouchers.filter((v) => v.voucher_type === "reschedule_waiver");
    expect(cards).toHaveLength(4);
    expect(cards[0].amount_yuan).toBeNull();
    expect(String(cards[0].expires_at).startsWith("2027-12-27")).toBe(true);

    const again = await grantActivationPerks(svc, "holder", NOW);
    expect(again.cardsGranted).toBe(0);
    expect(again.feeWaiver.granted).toBe(false);
    expect(stores.user_vouchers).toHaveLength(5);
  });

  it("次月惰性补发 50% 券（月底过期）", async () => {
    const jan = Date.parse("2027-01-05T00:00:00.000Z");
    const { svc, stores } = makeSvc({
      user_memberships: [membershipRow("holder", { expires_at: "2027-02-09T00:00:00.000Z" })],
      group_members: [gm("holder")],
      user_vouchers: [],
    });
    const res = await ensureMonthlyFeeWaiverVoucher(svc, "holder", jan);
    expect(res.discountPct).toBe(50);
    expect(res.granted).toBe(true);
    expect(stores.user_vouchers[0].expires_at).toBe("2027-02-01T00:00:00.000Z");
  });

  it("豁免卡消费：候选 [本人, 持卡人] 命中持卡人卡并原子翻 used；无卡返回 null", async () => {
    const card = (id: string, user_id: string) => ({
      id,
      user_id,
      voucher_type: "reschedule_waiver",
      amount_yuan: null,
      discount_pct: null,
      status: "available",
      source_ref: `reschedule-card:${user_id}:1:0`,
      expires_at: "2027-12-27T00:00:00.000Z",
      used_contract_id: null,
    });
    const { svc, stores } = makeSvc({
      user_memberships: [membershipRow("holder")],
      group_members: [gm("holder"), gm("member1")],
      user_vouchers: [card("v1", "holder"), card("v2", "holder")],
    });
    const used = await consumeRescheduleWaiverCard(svc, ["member1", "holder"], "contract-1", NOW);
    expect(used?.holderUserId).toBe("holder");
    expect(stores.user_vouchers.find((v) => v.id === used?.voucherId)?.status).toBe("used");
    expect(stores.user_vouchers.find((v) => v.id === used?.voucherId)?.used_contract_id).toBe("contract-1");
    const used2 = await consumeRescheduleWaiverCard(svc, ["member1", "holder"], "contract-2", NOW);
    expect(used2).not.toBeNull();
    const used3 = await consumeRescheduleWaiverCard(svc, ["member1", "holder"], "contract-3", NOW);
    expect(used3).toBeNull();
  });
});
