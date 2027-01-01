import { describe, it, expect } from "vitest";
import { findDirectHistoryBlock } from "./direct-contract-eligibility";

type Row = Record<string, unknown>;

function makeSvc(stores: Record<string, Row[]>) {
  const builder = (table: string) => {
    const rows = (stores[table] ??= []);
    let inIds: unknown[] | null = null;
    let inCol = "";
    const b: Record<string, unknown> = {
      select: () => b,
      eq: () => b,
      in: (c: string, vals: unknown[]) => { inCol = c; inIds = vals; return b; },
      order: () => b,
      limit: () => b,
      then: (res: (v: unknown) => unknown) =>
        res({ data: inIds ? rows.filter((r) => inIds!.includes(r[inCol])) : rows, error: null }),
    };
    return b;
  };
  return { from: (t: string) => builder(t) } as never;
}

const pair = { buyerId: "buyer-1", providerId: "prov-1" };

describe("第2-2A刀 自带直签历史套利拦截（findDirectHistoryBlock）", () => {
  it("零历史记录 → 放行（外部真正新带入客户）", async () => {
    const svc = makeSvc({ demands: [], contracts: [] });
    expect(await findDirectHistoryBlock(svc, pair)).toBe(false);
  });

  it("此前普通撮合成交（合同非直签）→ 拦截（任意方向）", async () => {
    const svc = makeSvc({
      demands: [],
      contracts: [{ customer_id: "buyer-1", provider_id: "prov-1", is_direct_contract: false }],
    });
    expect(await findDirectHistoryBlock(svc, pair)).toBe(true);
    const svcReverse = makeSvc({
      demands: [],
      contracts: [{ customer_id: "prov-1", provider_id: "buyer-1", is_direct_contract: null }],
    });
    expect(await findDirectHistoryBlock(svcReverse, pair)).toBe(true);
  });

  it("此前普通定向/匹配需求（非直签）→ 拦截", async () => {
    const svc = makeSvc({
      demands: [{ demander_id: "buyer-1", target_provider_id: "prov-1", matched_provider_id: null, is_direct_contract: false }],
      contracts: [],
    });
    expect(await findDirectHistoryBlock(svc, pair)).toBe(true);
    const svc2 = makeSvc({
      demands: [{ demander_id: "prov-1", target_provider_id: null, matched_provider_id: "buyer-1", is_direct_contract: null }],
      contracts: [],
    });
    expect(await findDirectHistoryBlock(svc2, pair)).toBe(true);
  });

  it("此前仅有直签记录 → 不拦截（直签复约仍可走直签通道）", async () => {
    const svc = makeSvc({
      demands: [{ demander_id: "buyer-1", target_provider_id: "prov-1", matched_provider_id: "prov-1", is_direct_contract: true }],
      contracts: [{ customer_id: "buyer-1", provider_id: "prov-1", is_direct_contract: true }],
    });
    expect(await findDirectHistoryBlock(svc, pair)).toBe(false);
  });

  it("与第三方的历史记录无关 → 放行", async () => {
    const svc = makeSvc({
      demands: [{ demander_id: "buyer-1", target_provider_id: "someone-else", matched_provider_id: "someone-else", is_direct_contract: false }],
      contracts: [{ customer_id: "buyer-1", provider_id: "someone-else", is_direct_contract: false }],
    });
    expect(await findDirectHistoryBlock(svc, pair)).toBe(false);
  });
});
