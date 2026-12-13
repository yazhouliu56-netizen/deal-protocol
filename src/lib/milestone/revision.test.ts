import { describe, it, expect } from "vitest";
import { requestRevisionRow } from "./rows";

/** 通用链替身：按表返回行，update 记录载荷，select 收尾回成功行。 */
function fakeSvc(opts: {
  row: Record<string, unknown>;
  contract: Record<string, unknown>;
  updates: Array<{ table: string; row: Record<string, unknown> }>;
}) {
  const chain = (table: string, single: unknown) => {
    const c: Record<string, unknown> = {
      select: () => c,
      eq: () => c,
      in: () => c,
      order: () => c,
      limit: () => c,
      maybeSingle: async () => ({ data: single, error: null }),
      single: async () => ({ data: single, error: null }),
      update: (row: Record<string, unknown>) => {
        opts.updates.push({ table, row });
        return c;
      },
      insert: () => Promise.resolve({ error: null }),
      then: (res: (v: unknown) => void) => res({ data: [{ id: "x1" }], error: null }),
    };
    return c;
  };
  return {
    from: (table: string) => {
      if (table === "milestone_schedules") return chain(table, opts.row);
      if (table === "contracts") return chain(table, opts.contract);
      return chain(table, null);
    },
  } as unknown as Parameters<typeof requestRevisionRow>[0];
}

const baseContract = { customer_id: "cu1", provider_id: "pr1", fund_status: "HELD", dispute_status: null };
const baseRow = {
  id: "m1", contract_id: "c1", title: "第1期", amount: 100, step_number: 1,
  status: "SUBMITTED", sla_hours: 48, auto_confirm_at: "2026-12-15T00:00:00Z",
  revision_count: 0, revision_comment: null, revision_at: null,
};

describe("退回整改（模块5）", () => {
  it("需求方退回：行回 PENDING、清倒计时、次数+1、意见落库", async () => {
    const updates: Array<{ table: string; row: Record<string, unknown> }> = [];
    const svc = fakeSvc({ row: baseRow, contract: baseContract, updates });
    const r = await requestRevisionRow(svc, "m1", "cu1", "厨房边角还有油污，请再擦一遍");
    expect(r.revisionCount).toBe(1);
    const upd = updates.find((u) => u.table === "milestone_schedules");
    expect(upd?.row).toMatchObject({ status: "PENDING", auto_confirm_at: null, revision_count: 1 });
    expect(String(upd?.row.revision_comment)).toContain("油污");
  });

  it("服务方本人退回 → 403；非 SUBMITTED → 409；意见为空 → 400", async () => {
    const updates: Array<{ table: string; row: Record<string, unknown> }> = [];
    const svc = fakeSvc({ row: baseRow, contract: baseContract, updates });
    await expect(requestRevisionRow(svc, "m1", "pr1", "有问题")).rejects.toMatchObject({ status: 403 });
    await expect(requestRevisionRow(svc, "m1", "cu1", "  ")).rejects.toMatchObject({ status: 400 });

    const svc2 = fakeSvc({ row: { ...baseRow, status: "PENDING" }, contract: baseContract, updates: [] });
    await expect(requestRevisionRow(svc2, "m1", "cu1", "请整改")).rejects.toMatchObject({ status: 409 });
  });
});
