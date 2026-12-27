import { describe, expect, it } from "vitest";
import {
  agreeSplit,
  createOrganization,
  getActivePartnerMember,
  joinOrganizationByPromoCode,
  leaveOrganization,
  resolveOrgIdsForUser,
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

const orgRow = {
  id: "org1",
  name: "幸福驿站",
  org_type: "community_hub",
  owner_user_id: "boss",
  capabilities: ["promotion", "team_management"],
  split_rule: {},
  promo_code: "PROMO123",
  status: "active",
  cultivation_days: 90,
  cultivation_max_orders: 10,
  promo_fee_pct: 20,
  created_at: "2026-12-01T00:00:00.000Z",
};
const memberRow = (user_id: string, extra: Row = {}) => ({
  id: `pm-${user_id}`,
  org_id: "org1",
  user_id,
  role: "member",
  agreed_split_pct: null as number | null,
  agreed_at: null as string | null,
  left_at: null as string | null,
  created_at: "2026-12-02T00:00:00.000Z",
  ...extra,
});

describe("批20 合作组织服务", () => {
  it("建组织校验：类型非法/能力空选拒收；合法建册含领袖行与推广码", async () => {
    const { svc, stores } = makeSvc({ partner_organizations: [], partner_members: [] });
    await expect(
      createOrganization(svc, "boss", { name: "X", orgType: "bogus" as never, capabilities: ["promotion"] }),
    ).rejects.toMatchObject({ code: "PARTNER_ORG_TYPE_INVALID" });
    await expect(
      createOrganization(svc, "boss", { name: "X", orgType: "service_team", capabilities: [] }),
    ).rejects.toMatchObject({ code: "PARTNER_CAPABILITY_REQUIRED" });

    const org = await createOrganization(svc, "boss", { name: "幸福驿站", orgType: "community_hub", capabilities: ["promotion", "team_management"] });
    expect(org.promo_code).toMatch(/^[A-Z0-9]{8}$/);
    expect(org.cultivation_days).toBe(90);
    expect(org.cultivation_max_orders).toBe(10);
    expect(stores.partner_members).toHaveLength(1);
    expect(stores.partner_members[0].role).toBe("leader");
  });

  it("扫码入团：新行比例待签；退团重入重置签约", async () => {
    const { svc, stores } = makeSvc({
      partner_organizations: [orgRow],
      partner_members: [memberRow("left1", { left_at: "2026-12-10T00:00:00.000Z", agreed_split_pct: 12, agreed_at: "2026-12-03T00:00:00.000Z" })],
    });
    const joined = await joinOrganizationByPromoCode(svc, "new1", "promo123");
    expect(joined.role).toBe("member");
    const re = await joinOrganizationByPromoCode(svc, "left1", "PROMO123");
    expect(re.alreadyMember).toBe(false);
    const leftRow = stores.partner_members.find((m) => m.user_id === "left1");
    expect(leftRow?.left_at).toBeNull();
    expect(leftRow?.agreed_split_pct).toBeNull();
    await expect(joinOrganizationByPromoCode(svc, "x", "NOPE1234")).rejects.toMatchObject({ code: "PARTNER_PROMO_INVALID" });
  });

  it("电子签约：≤15% 确认留时间戳；超限拒签；组织主/非成员拒签", async () => {
    const { svc, stores } = makeSvc({
      partner_organizations: [orgRow],
      partner_members: [memberRow("m1")],
    });
    const agreed = await agreeSplit(svc, "org1", "m1", 10);
    expect(agreed.agreedSplitPct).toBe(10);
    expect(typeof agreed.agreedAt).toBe("string");
    expect(stores.partner_members[0].agreed_split_pct).toBe(10);
    await expect(agreeSplit(svc, "org1", "m1", 16)).rejects.toMatchObject({ code: "PARTNER_SPLIT_INVALID" });
    await expect(agreeSplit(svc, "org1", "boss", 10)).rejects.toMatchObject({ code: "PARTNER_SPLIT_OWNER_FORBIDDEN" });
    await expect(agreeSplit(svc, "org1", "stranger", 10)).rejects.toMatchObject({ code: "PARTNER_NOT_MEMBER" });
  });

  it("退团恢复单体：left_at 落戳后不再算成员；组织主不可退", async () => {
    const { svc, stores } = makeSvc({
      partner_organizations: [orgRow],
      partner_members: [memberRow("m1", { role: "leader" })],
    });
    await leaveOrganization(svc, "org1", "m1");
    expect(stores.partner_members[0].left_at).not.toBeNull();
    expect(await getActivePartnerMember(svc, "org1", "m1")).toBeNull();
    await expect(leaveOrganization(svc, "org1", "boss")).rejects.toMatchObject({ code: "PARTNER_OWNER_CANNOT_LEAVE" });
  });

  it("组织集合解析：自有 + 活跃成员并集（自撮合判定数据源）", async () => {
    const { svc } = makeSvc({
      partner_organizations: [orgRow, { ...orgRow, id: "org2", owner_user_id: "u9", promo_code: "PROMO999" }],
      partner_members: [memberRow("u9", { org_id: "org1" }), memberRow("u9", { id: "pm-x", org_id: "org2", left_at: "2026-12-05T00:00:00.000Z" })],
    });
    const ids = await resolveOrgIdsForUser(svc, "u9");
    expect(ids.sort()).toEqual(["org1", "org2"]);
  });
});
