import { describe, it, expect } from "vitest";
import { computePublishQuota, weekStartMs, WEEKLY_FREE_PUBLISH_LIMIT } from "./publish-deposit";

function fakeSvc(opts: {
  demands: Array<{ id: string }>;
  deposits: Array<{ demand_id: string | null; status: string }>;
  contracts: Array<{ demand_id: string | null; fund_status: string }>;
}) {
  const chain = (rows: unknown[]) => {
    const c: Record<string, unknown> = {
      select: () => c,
      eq: () => c,
      gte: () => c,
      in: () => c,
      limit: () => Promise.resolve({ data: rows, error: null }),
      then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
        Promise.resolve({ data: rows, error: null }).then(res, rej),
    };
    return c;
  };
  return {
    from: (table: string) => {
      if (table === "demands") return chain(opts.demands);
      if (table === "demand_publish_deposits") return chain(opts.deposits);
      if (table === "contracts") return chain(opts.contracts);
      throw new Error(`unexpected ${table}`);
    },
  } as unknown as Parameters<typeof computePublishQuota>[0];
}

describe("周免费额度派生核算（模块4）", () => {
  it("weekStartMs 落在周一零点（UTC）", () => {
    const wed = Date.parse("2026-12-16T10:00:00Z"); // 周三
    const start = new Date(weekStartMs(wed));
    expect(start.getUTCDay()).toBe(1);
    expect(start.getUTCHours()).toBe(0);
  });

  it("3 张在途免费单占满 → depositRequired", async () => {
    const svc = fakeSvc({
      demands: [{ id: "d1" }, { id: "d2" }, { id: "d3" }],
      deposits: [],
      contracts: [],
    });
    const q = await computePublishQuota(svc, "u1", Date.parse("2026-12-16T10:00:00Z"));
    expect(q.weekUsedFree).toBe(3);
    expect(q.freeRemaining).toBe(0);
    expect(q.depositRequired).toBe(true);
    expect(q.weekLimit).toBe(WEEKLY_FREE_PUBLISH_LIMIT);
  });

  it("缴过诚意金的单与已 HELD 的免费单都不占额（成交回补）", async () => {
    const svc = fakeSvc({
      demands: [{ id: "d1" }, { id: "d2" }, { id: "d3" }, { id: "d4" }],
      deposits: [{ demand_id: "d4", status: "refunded" }],
      contracts: [{ demand_id: "d1", fund_status: "HELD" }],
    });
    const q = await computePublishQuota(svc, "u1", Date.parse("2026-12-16T10:00:00Z"));
    // d1 已托管回补、d4 缴过诚意金不占免费额 → 仅 d2/d3 占额
    expect(q.weekUsedFree).toBe(2);
    expect(q.freeRemaining).toBe(1);
    expect(q.depositRequired).toBe(false);
  });
});
