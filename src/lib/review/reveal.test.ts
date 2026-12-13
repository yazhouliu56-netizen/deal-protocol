import { describe, it, expect } from "vitest";
import { revealContractReviews, starToPassedCount } from "./reveal";

/** 通用链替身：order_reviews select 回行、update 记录；profiles 读 80 分并记录更新。 */
function fakeSvc(rows: Array<Record<string, unknown>>) {
  const updates: Array<{ table: string; row: Record<string, unknown> }> = [];
  const flippedIds: string[] = [];
  const chain = (table: string) => {
    const c: Record<string, unknown> = {
      select: () => c,
      eq: () => c,
      maybeSingle: async () =>
        table === "profiles"
          ? { data: { credit_score: 80 }, error: null }
          : { data: null, error: null },
      update: (row: Record<string, unknown>) => {
        updates.push({ table, row });
        return c;
      },
      insert: (row: Record<string, unknown>) => {
        updates.push({ table, row });
        return Promise.resolve({ error: null });
      },
      then: (res: (v: unknown) => void) => {
        if (table === "order_reviews") {
          // update(...).eq(...).eq(...).select("*").maybeSingle() 的回显在 then 之外处理
          return res({ data: rows, error: null });
        }
        return res({ data: null, error: null });
      },
    };
    if (table === "order_reviews") {
      // select("*") 后 maybeSingle 用于翻转回显：按当前行首行回（测试只验状态翻转与信用应用）
      c.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
      const origUpdate = c.update as (row: Record<string, unknown>) => Record<string, unknown>;
      c.update = (row: Record<string, unknown>) => {
        updates.push({ table, row });
        const ret = origUpdate(row);
        (ret as Record<string, unknown>).select = () => ret;
        return ret;
      };
      void flippedIds;
    }
    return c as never;
  };
  const svc = { from: (t: string) => chain(t) };
  return { svc: svc as never, updates };
}

const baseRow = {
  contract_id: "c1",
  rating: 5,
  comment: "很好",
  credit_applied: false,
  reviewee_reply: null,
};

describe("revealContractReviews（模块7 双盲揭晓）", () => {
  it("单方已评未到期：保持盲态、不应用信用", async () => {
    const rows = [{
      ...baseRow, id: "r1", reviewer_id: "A", reviewee_id: "B",
      blind_state: "blind", reveal_at: "2099-01-01T00:00:00.000Z",
    }];
    const { svc, updates } = fakeSvc(rows);
    const out = await revealContractReviews(svc, "c1", new Date("2026-12-13T00:00:00Z"));
    expect(out[0].blind_state).toBe("blind");
    expect(updates.some((u) => u.table === "profiles")).toBe(false);
  });

  it("双方齐评：立即同时揭晓并各应用一次信用（5★ +2 → 82）", async () => {
    const rows = [
      { ...baseRow, id: "r1", reviewer_id: "A", reviewee_id: "B", rating: 5, blind_state: "blind", reveal_at: "2099-01-01T00:00:00.000Z" },
      { ...baseRow, id: "r2", reviewer_id: "B", reviewee_id: "A", rating: 4, blind_state: "blind", reveal_at: "2099-01-01T00:00:00.000Z" },
    ];
    const { svc, updates } = fakeSvc(rows);
    const out = await revealContractReviews(svc, "c1", new Date("2026-12-13T00:00:00Z"));
    expect(out.every((r) => r.blind_state === "revealed")).toBe(true);
    const creditUpdates = updates.filter((u) => u.table === "profiles");
    expect(creditUpdates.length).toBeGreaterThanOrEqual(1);
    expect(creditUpdates.some((u) => u.row.credit_score === 82)).toBe(true);
    expect(updates.some((u) => u.table === "credit_events")).toBe(true);
  });

  it("单方到期：自动揭晓；已应用信用不重复应用", async () => {
    const rows = [{
      ...baseRow, id: "r1", reviewer_id: "A", reviewee_id: "B", rating: 1,
      blind_state: "blind", reveal_at: "2026-12-01T00:00:00.000Z", credit_applied: true,
    }];
    const { svc, updates } = fakeSvc(rows);
    const out = await revealContractReviews(svc, "c1", new Date("2026-12-13T00:00:00Z"));
    expect(out[0].blind_state).toBe("revealed");
    expect(updates.some((u) => u.table === "profiles")).toBe(false);
  });

  it("星级→好评勾数映射（4★+ 记好评）", () => {
    expect(starToPassedCount(5)).toBe(3);
    expect(starToPassedCount(4)).toBe(2);
    expect(starToPassedCount(3)).toBe(1);
    expect(starToPassedCount(1)).toBe(0);
  });
});
