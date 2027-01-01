import { describe, expect, it } from "vitest";
import {
  createHousehold,
  getMaskedHouseholdTaboos,
  getMaskedHouseholdTaboosMap,
  inviteByPhone,
  joinHouseholdByInviteCode,
  leaveHousehold,
  notifyHouseholdOrderCreated,
  updateSharedAssets,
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
      let conflictCols: string[] = [];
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
        if (mode === "upsert") {
          const rowsIn = Array.isArray(payload) ? payload : [payload ?? {}];
          const out: Row[] = [];
          for (const r of rowsIn) {
            const existing = (stores[table] ?? []).find((row) => conflictCols.every((c) => row[c] === r[c]));
            if (existing) {
              Object.assign(existing, r);
              out.push(existing);
            } else out.push(doInsert([r])[0]);
          }
          return { data: out, error: null };
        }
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
        upsert: (row: Row | Row[], opts?: { onConflict?: string }) => {
          mode = "upsert";
          payload = row;
          conflictCols = (opts?.onConflict ?? "").split(",").map((s) => s.trim()).filter(Boolean);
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
          if (mode === "upsert") {
            const res = execThen();
            return { data: (res.data as Row[])[0] ?? null, error: null };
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

const groupRow = { id: "g1", group_type: "household", name: "幸福一家", owner_user_id: "owner", invite_code: "CODE1234", shared_assets: { address: "旧地址" } };
const member = (user_id: string, member_role: string) => ({ id: `m-${user_id}`, group_id: "g1", user_id, member_role, joined_at: "2026-12-01T00:00:00.000Z" });

describe("批20 家庭服务", () => {
  it("创建家庭：组行 + 创建者 payer_admin 入组 + 邀请码形态", async () => {
    const { svc, stores } = makeSvc({ account_groups: [], group_members: [] });
    const group = await createHousehold(svc, "owner", { name: "幸福一家" });
    expect(group.owner_user_id).toBe("owner");
    expect(group.invite_code).toMatch(/^[A-Z0-9]{8}$/);
    expect(stores.group_members).toHaveLength(1);
    expect(stores.group_members[0].member_role).toBe("payer_admin");
  });

  it("邀请码加入：第 5 人可入，满 5 人拒（HOUSEHOLD_FULL）", async () => {
    const four = [member("owner", "payer_admin"), member("a", "elder_member"), member("b", "co_manager"), member("c", "elder_member")];
    const { svc } = makeSvc({ account_groups: [groupRow], group_members: four });
    const joined = await joinHouseholdByInviteCode(svc, "u5", "code1234");
    expect(joined.member.user_id).toBe("u5");
    expect(joined.alreadyMember).toBe(false);

    const five = [...four, member("u5", "elder_member")];
    const { svc: svc2 } = makeSvc({ account_groups: [groupRow], group_members: five });
    await expect(joinHouseholdByInviteCode(svc2, "u6", "CODE1234")).rejects.toMatchObject({ code: "HOUSEHOLD_FULL" });
    await expect(joinHouseholdByInviteCode(svc2, "u6", "WRONG99")).rejects.toMatchObject({ code: "HOUSEHOLD_CODE_INVALID" });
  });

  it("手机号邀请：户主可邀且发通知；长辈角色无邀请权", async () => {
    const seed = {
      account_groups: [groupRow],
      group_members: [member("owner", "payer_admin"), member("elder1", "elder_member")],
      profiles: [{ id: "target1", phone: "13800000000", name: "被邀人" }],
      notifications: [],
    };
    const { svc, stores } = makeSvc(seed);
    const res = await inviteByPhone(svc, "g1", "owner", "13800000000", "elder_member");
    expect(res.userId).toBe("target1");
    expect(stores.group_members.some((m) => m.user_id === "target1")).toBe(true);
    expect(stores.notifications).toHaveLength(1);
    expect(stores.notifications[0].user_id).toBe("target1");

    const { svc: svc2 } = makeSvc(seed);
    await expect(inviteByPhone(svc2, "g1", "elder1", "13800000000")).rejects.toMatchObject({ code: "HOUSEHOLD_INVITE_FORBIDDEN" });
    await expect(inviteByPhone(svc2, "g1", "owner", "13900000000")).rejects.toMatchObject({ code: "HOUSEHOLD_PHONE_NOT_FOUND" });
  });

  it("共享信息：白名单清洗后合并；非成员拒更新", async () => {
    const { svc } = makeSvc({ account_groups: [groupRow], group_members: [member("owner", "payer_admin")] });
    const updated = await updateSharedAssets(svc, "g1", "owner", { address: "新地址", pets: "布偶猫", password: "x", phone: "138" });
    expect(updated.address).toBe("新地址");
    expect(updated.pets).toBe("布偶猫");
    expect((updated as Record<string, unknown>).password).toBeUndefined();
    await expect(updateSharedAssets(svc, "g1", "stranger", { address: "x" })).rejects.toMatchObject({ code: "HOUSEHOLD_NOT_MEMBER" });
  });

  it("退出：户主不可离，普通成员可离", async () => {
    const { svc, stores } = makeSvc({ account_groups: [groupRow], group_members: [member("owner", "payer_admin"), member("a", "elder_member")] });
    await expect(leaveHousehold(svc, "g1", "owner")).rejects.toMatchObject({ code: "HOUSEHOLD_OWNER_CANNOT_LEAVE" });
    await leaveHousehold(svc, "g1", "a");
    expect(stores.group_members).toHaveLength(1);
  });

  it("长辈发单通知全部代付管理员（排除发起人）", async () => {
    const { svc, stores } = makeSvc({
      account_groups: [groupRow],
      group_members: [member("payer1", "payer_admin"), member("elder1", "elder_member"), member("payer2", "payer_admin")],
      notifications: [],
    });
    const count = await notifyHouseholdOrderCreated(svc, { accountGroupId: "g1", actorId: "elder1", demandId: "d1", title: "保洁" });
    expect(count).toBe(2);
    expect(stores.notifications.map((n) => n.user_id).sort()).toEqual(["payer1", "payer2"]);
  });

  it("第2A刀：读取家庭禁忌脱敏分段（手机号掩码）且批量映射同口径", async () => {
    const tabooGroup = {
      ...groupRow,
      shared_assets: { taboos: "忌油漆味；怕猫毛，联系13800138000" },
    };
    const { svc } = makeSvc({ account_groups: [tabooGroup], group_members: [member("owner", "payer_admin")] });
    const tabs = await getMaskedHouseholdTaboos(svc, "g1");
    expect(tabs).toEqual(["忌油漆味", "怕猫毛，联系138****8000"]);
    expect(JSON.stringify(tabs)).not.toContain("13800138000");
    const map = await getMaskedHouseholdTaboosMap(svc, ["g1", "missing-group"]);
    expect(map.get("g1")).toEqual(tabs);
    expect(map.get("missing-group")).toEqual([]);
  });

  it("第2A刀：无禁忌家庭读出空数组不抛错", async () => {
    const { svc } = makeSvc({ account_groups: [groupRow], group_members: [member("owner", "payer_admin")] });
    await expect(getMaskedHouseholdTaboos(svc, "g1")).resolves.toEqual([]);
  });
});
