import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/gang-rules", () => ({
  checkMutualBrushPair: async () => ({ hit: false, count: 0 }),
}));

import { applyCommissionBenefits } from "./batch20";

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
const memberSeed = (extra: Row = {}) => ({
  user_memberships: [
    {
      user_id: "provider1",
      plan_code: "super",
      status: "active",
      started_at: "2026-12-10T00:00:00.000Z",
      expires_at: "2027-01-09T00:00:00.000Z",
      monthly_commission_saved_yuan: 0,
      monthly_free_posts_used: 0,
      monthly_buddy_free_used: 0,
      ...extra,
    },
  ],
  group_members: [],
  user_vouchers: [],
  partner_members: [],
  partner_organizations: [],
});

describe("批20 结算佣金减免（保底钳制 + 免券 + 直签禁补贴）", () => {
  it("会员减免经 8% 保底钳制：佣金 ¥81/基数 ¥1000 只准减 ¥1.00（无券时）", async () => {
    const { svc } = makeSvc(memberSeed());
    const res = await applyCommissionBenefits(svc, {
      providerId: "provider1",
      demanderId: "customer1",
      commissionableYuan: 1000,
      grossCommissionCents: 8100,
      nowMs: NOW,
      // 不传 contractId → 不走券路径，纯验保底
    });
    expect(res.membershipDiscountCents).toBe(100);
    expect(res.payableCommissionCents).toBe(8000);
  });

  it("直签通道零减免零券：佣金原额实收（禁叠加一切平台补贴）", async () => {
    const { svc, stores } = makeSvc(memberSeed());
    const res = await applyCommissionBenefits(svc, {
      providerId: "provider1",
      demanderId: "customer1",
      isDirectContract: true,
      commissionableYuan: 1000,
      grossCommissionCents: 4000,
      contractId: "contract-direct",
      nowMs: NOW,
    });
    expect(res.payableCommissionCents).toBe(4000);
    expect(res.membershipDiscountCents).toBe(0);
    expect(res.voucherId).toBeNull();
    expect(stores.user_vouchers).toHaveLength(0);
  });

  it("当月 100% 免服务费券：保底后剩余佣金全免（券一张只用一次）", async () => {
    const { svc, stores } = makeSvc(memberSeed());
    const res = await applyCommissionBenefits(svc, {
      providerId: "provider1",
      demanderId: "customer1",
      commissionableYuan: 1000,
      grossCommissionCents: 9000,
      contractId: "contract-waive",
      nowMs: NOW,
    });
    // 减免 ¥2.25 → ¥87.75，再 100% 券清零。
    expect(res.voucherDiscountCents).toBeGreaterThan(0);
    expect(res.payableCommissionCents).toBe(0);
    expect(res.voucherId).not.toBeNull();
    const used = stores.user_vouchers.filter((v) => v.status === "used");
    expect(used).toHaveLength(1);
    expect(used[0].used_contract_id).toBe("contract-waive");
  });

  it("非会员零漂移：佣金原额、无券发放", async () => {
    const { svc, stores } = makeSvc({ user_memberships: [], group_members: [], user_vouchers: [], partner_members: [], partner_organizations: [] });
    const res = await applyCommissionBenefits(svc, {
      providerId: "nobody",
      demanderId: "customer1",
      commissionableYuan: 1000,
      grossCommissionCents: 9000,
      contractId: "contract-plain",
      nowMs: NOW,
    });
    expect(res.payableCommissionCents).toBe(9000);
    expect(res.voucherId).toBeNull();
    expect(stores.user_vouchers).toHaveLength(0);
  });

  it("自撮合屏蔽：benefitsShielded 时减免与券全跳过、佣金原额", async () => {
    const { svc, stores } = makeSvc(memberSeed());
    const res = await applyCommissionBenefits(svc, {
      providerId: "provider1",
      demanderId: "customer1",
      commissionableYuan: 1000,
      grossCommissionCents: 9000,
      benefitsShielded: true,
      contractId: "contract-self",
      nowMs: NOW,
    });
    expect(res.payableCommissionCents).toBe(9000);
    expect(res.membershipDiscountCents).toBe(0);
    expect(stores.user_vouchers).toHaveLength(0);
  });

  it("第2-2A刀：定向单/复约单禁叠免服务费券（会员付费减免照常，券不消费）", async () => {
    const { svc, stores } = makeSvc(memberSeed());
    const res = await applyCommissionBenefits(svc, {
      providerId: "provider1",
      demanderId: "customer1",
      isTargetedOrRepeat: true,
      commissionableYuan: 1000,
      grossCommissionCents: 9000,
      contractId: "contract-targeted",
      nowMs: NOW,
    });
    // 会员 2.5% 减免（保底后 ¥87.75）照常生效，比例免服务费券被禁止叠加
    expect(res.membershipDiscountCents).toBeGreaterThan(0);
    expect(res.payableCommissionCents).toBe(8775);
    expect(res.voucherId).toBeNull();
    expect(res.voucherDiscountCents).toBe(0);
    expect(stores.user_vouchers).toHaveLength(0);
  });
});
