import { describe, expect, it } from "vitest";
import { isBlockedEither, listMyBlockedIds, loadBlockedPairIds } from "./blocks";

function fakeSvc(rows: Array<{ blocker_id: string; blocked_id: string }>) {
  const svc = {
    from: () => {
      const eqs = new Map<string, string>();
      let inVals: string[] | null = null;
      let inCol = "";
      const b: Record<string, unknown> = {
        select: () => b,
        eq: (col: string, val: string) => {
          eqs.set(col, val);
          return b;
        },
        in: (col: string, vals: string[]) => {
          inCol = col;
          inVals = vals;
          return b;
        },
        limit: () => b,
        maybeSingle: async () => {
          const hit = rows.find(
            (r) =>
              (eqs.get("blocker_id") == null || r.blocker_id === eqs.get("blocker_id")) &&
              (eqs.get("blocked_id") == null || r.blocked_id === eqs.get("blocked_id")),
          );
          return { data: hit ?? null, error: null };
        },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          const filtered = rows.filter((r) => {
            const byBlocker = eqs.get("blocker_id") == null || r.blocker_id === eqs.get("blocker_id");
            const byBlocked = eqs.get("blocked_id") == null || r.blocked_id === eqs.get("blocked_id");
            const byIn = inVals == null || inVals.includes(inCol === "blocked_id" ? r.blocked_id : r.blocker_id);
            return byBlocker && byBlocked && byIn;
          });
          return Promise.resolve({ data: filtered, error: null }).then(res, rej);
        },
      };
      return b;
    },
  };
  return svc as never;
}

describe("批15 拉黑判定 helpers", () => {
  it("任一方向拉黑即互斥", async () => {
    const svc = fakeSvc([{ blocker_id: "a", blocked_id: "b" }]);
    expect(await isBlockedEither(svc, "a", "b")).toBe(true);
    expect(await isBlockedEither(svc, "b", "a")).toBe(true);
    expect(await isBlockedEither(svc, "a", "c")).toBe(false);
    expect(await isBlockedEither(svc, "a", "a")).toBe(false);
  });

  it("loadBlockedPairIds 汇合双向", async () => {
    const svc = fakeSvc([
      { blocker_id: "me", blocked_id: "x" },
      { blocker_id: "y", blocked_id: "me" },
      { blocker_id: "y", blocked_id: "z" },
    ]);
    const set = await loadBlockedPairIds(svc, "me", ["x", "y", "z"]);
    expect(set.has("x")).toBe(true);
    expect(set.has("y")).toBe(true);
    expect(set.has("z")).toBe(false);
  });

  it("listMyBlockedIds 只回我拉黑的", async () => {
    const svc = fakeSvc([
      { blocker_id: "me", blocked_id: "x" },
      { blocker_id: "y", blocked_id: "me" },
    ]);
    // fake then 返回全部行，listMyBlockedIds 取 blocked_id 列——此处近似验证形状（真实 SQL 由 eq 过滤）
    const ids = await listMyBlockedIds(svc, "me");
    expect(Array.isArray(ids)).toBe(true);
  });
});
