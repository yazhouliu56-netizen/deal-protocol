import { describe, it, expect } from "vitest";
import { expireContractIfOverdue } from "./expire";

/** 通用链替身：update/insert/select 全记录后自返，await 得成功结果。 */
function makeSvc() {
  const updates: Array<{ table: string; row: Record<string, unknown> }> = [];
  const chain = (table: string): Record<string, unknown> => {
    const c: Record<string, unknown> = {
      select: () => c,
      eq: () => c,
      in: () => c,
      order: () => c,
      limit: () => c,
      update: (row: Record<string, unknown>) => {
        updates.push({ table, row });
        return c;
      },
      insert: () => c,
      then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
        Promise.resolve({ data: [{ id: "x1" }], error: null }).then(res, rej),
    };
    return c;
  };
  return {
    updates,
    svc: { from: (table: string) => chain(table) } as unknown as Parameters<typeof expireContractIfOverdue>[0],
  };
}

const past = new Date(Date.now() - 60_000).toISOString();
const future = new Date(Date.now() + 3600_000).toISOString();

describe("惰性过期（模块3 堵 LOCKED 悬挂）", () => {
  it("LOCKED 未付超期 → 作废并释放", async () => {
    const { svc, updates } = makeSvc();
    const hit = await expireContractIfOverdue(svc, {
      id: "c1", demand_id: "d1", customer_id: "cu1", provider_id: "pr1",
      fund_status: "PENDING_HELD", negotiation_status: "LOCKED", payment_deadline: past,
    });
    expect(hit).toBe(true);
    expect(updates.some((u) => u.table === "contracts" && u.row.fund_status === "CANCELLED")).toBe(true);
    expect(updates.some((u) => u.table === "demands" && u.row.status === "OPEN")).toBe(true);
  });

  it("DRAFT 超期 → 作废；未超期不处理；已托管不处理", async () => {
    const a = makeSvc();
    expect(await expireContractIfOverdue(a.svc, {
      id: "c2", demand_id: "d2", customer_id: "cu1", provider_id: "pr1",
      fund_status: "PENDING_HELD", negotiation_status: "DRAFT", payment_deadline: past,
    })).toBe(true);

    const b = makeSvc();
    expect(await expireContractIfOverdue(b.svc, {
      id: "c3", demand_id: "d3", customer_id: "cu1", provider_id: "pr1",
      fund_status: "PENDING_HELD", negotiation_status: "LOCKED", payment_deadline: future,
    })).toBe(false);
    expect(b.updates).toHaveLength(0);

    const c = makeSvc();
    expect(await expireContractIfOverdue(c.svc, {
      id: "c4", demand_id: "d4", customer_id: "cu1", provider_id: "pr1",
      fund_status: "HELD", negotiation_status: "LOCKED", payment_deadline: past,
    })).toBe(false);
  });
});
