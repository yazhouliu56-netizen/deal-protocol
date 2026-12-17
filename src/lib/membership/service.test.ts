import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/gang-rules", () => ({
  checkMutualBrushPair: async () => ({ hit: false, count: 0 }),
}));

import { grantVoucher, loadMembership } from "./service";

type Row = Record<string, unknown>;

function makeSvc(seed: Record<string, Row[]>) {
  const stores: Record<string, Row[]> = {};
  for (const [k, v] of Object.entries(seed)) stores[k] = v.map((r) => ({ ...r }));
  let seq = 0;
  const svc = {
    from: (table: string) => {
      let mode: "select" | "insert" = "select";
      let payload: Row | Row[] | null = null;
      const eqs: Array<[string, unknown]> = [];
      const b: Record<string, unknown> = {
        select: () => b,
        insert: (row: Row | Row[]) => {
          mode = "insert";
          payload = row;
          return b;
        },
        eq: (c: string, v: unknown) => {
          if (mode === "insert") return b;
          eqs.push([c, v]);
          return b;
        },
        order: () => b,
        limit: () => b,
        gt: () => b,
        single: async () => {
          const arr = Array.isArray(payload) ? payload : [payload ?? {}];
          const inserted = arr.map((r) => ({ id: `id-${++seq}`, ...r }));
          (stores[table] ??= []).push(...inserted);
          return { data: inserted[0], error: null };
        },
        maybeSingle: async () => {
          let rows = [...(stores[table] ?? [])];
          for (const [c, v] of eqs) rows = rows.filter((r) => r[c] === v);
          return { data: rows[0] ?? null, error: null };
        },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          const rows = [...(stores[table] ?? [])].filter((r) => eqs.every(([c, v]) => r[c] === v));
          return Promise.resolve({ data: rows, error: null }).then(res, rej);
        },
      };
      return b;
    },
  };
  return { svc: svc as never, stores };
}

describe("批19C 会员读取与券幂等发放", () => {
  it("无会员行按普通额度；过期会员 inactive", async () => {
    const { svc } = makeSvc({ user_memberships: [] });
    const view = await loadMembership(svc, "u1");
    expect(view.active).toBe(false);
    expect(view.perks).toMatchObject({ weeklyFreePosts: 3 });

    const { svc: svc2 } = makeSvc({
      user_memberships: [
        { user_id: "u1", plan_code: "super", status: "active", started_at: "2026-12-01T00:00:00.000Z", expires_at: "2026-12-10T00:00:00.000Z", monthly_commission_saved_yuan: 40, monthly_free_posts_used: 2, monthly_buddy_free_used: 1 },
      ],
    });
    const expired = await loadMembership(svc2, "u1", Date.parse("2026-12-16T00:00:00.000Z"));
    expect(expired.active).toBe(false);
  });

  it("券发放幂等：同来源二次发放被去重", async () => {
    const { svc, stores } = makeSvc({ user_vouchers: [], user_memberships: [] });
    const now = Date.parse("2026-12-16T00:00:00.000Z");
    const first = await grantVoucher(svc, "u1", "repurchase_14d", "settled:c1", { nowMs: now });
    expect(first.granted).toBe(true);
    const second = await grantVoucher(svc, "u1", "repurchase_14d", "settled:c1", { nowMs: now });
    expect(second.granted).toBe(false);
    expect(second.reason).toBe("duplicate");
    expect(stores.user_vouchers).toHaveLength(1);
    expect(stores.user_vouchers[0].amount_yuan).toBe(15);
  });
});
