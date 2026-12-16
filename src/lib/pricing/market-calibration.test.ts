import { describe, it, expect } from "vitest";
import {
  decayWeightForAge,
  fetchMarketReference,
  flowUpliftFor,
  percentileOf,
  summarizeMarket,
  trimmedMedian,
  weightedPercentileOf,
} from "./market-calibration";

describe("summarizeMarket（模块9 历史成交校准）", () => {
  it("样本不足 5 回 null（不校准）", () => {
    expect(summarizeMarket([100, 200, 300])).toBeNull();
  });

  it("达标样本输出 P25/P50/P75（乱序输入先排序）", () => {
    const m = summarizeMarket([500, 100, 300, 200, 400, 250, 350, 150, 450, 280]);
    expect(m?.n).toBe(10);
    expect(m?.p25).toBeLessThanOrEqual(m?.p50 ?? 0);
    expect(m?.p50).toBeLessThanOrEqual(m?.p75 ?? 0);
    expect(m?.p50).toBe(300);
  });

  it("percentileOf 边界：空回 null、q=0 取最小", () => {
    expect(percentileOf([], 0.5)).toBeNull();
    expect(percentileOf([10, 20, 30], 0)).toBe(10);
  });
});

describe("批19A 时间衰减权重与去极值中位数", () => {
  it("近 7 天权重 ×2、8–30 天权重 1", () => {
    expect(decayWeightForAge(0)).toBe(2);
    expect(decayWeightForAge(7)).toBe(2);
    expect(decayWeightForAge(8)).toBe(1);
    expect(decayWeightForAge(30)).toBe(1);
  });

  it("加权中位偏向近期样本（与未加权中位不同）", () => {
    const samples = [
      { amount: 100, ageDays: 1 },
      { amount: 200, ageDays: 1 },
      { amount: 300, ageDays: 1 },
      { amount: 400, ageDays: 1 },
      { amount: 500, ageDays: 1 },
      { amount: 1000, ageDays: 20 },
    ];
    expect(weightedPercentileOf(samples, 0.5)).toBe(300);
    expect(weightedPercentileOf([], 0.5)).toBeNull();
  });

  it("trimmedMedian：小样本直取中位；大样本两端去 10% 极值", () => {
    expect(trimmedMedian([60, 80, 100])).toBe(80);
    expect(trimmedMedian([1, 50, 55, 60, 60, 65, 70, 75, 80, 90, 1000])).toBe(65);
    expect(trimmedMedian([])).toBeNull();
  });

  it("流拍校正：总量 ≥5 且流拍率 ≥40% → ×1.1，否则 ×1", () => {
    expect(flowUpliftFor(10, 4)).toBe(1.1);
    expect(flowUpliftFor(10, 3)).toBe(1);
    expect(flowUpliftFor(4, 4)).toBe(1);
  });
});

type Row = Record<string, unknown>;

function fakeSvc(tables: Record<string, Row[]>) {
  const build = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    const b: Record<string, unknown> = {
      select: () => b,
      ilike: (_col: string, pat: string) => {
        const kw = pat.replace(/%/g, "");
        rows = rows.filter((r) => String(r.title ?? "").includes(kw));
        return b;
      },
      gte: (col: string, v: string) => {
        rows = rows.filter((r) => String(r[col] ?? "") >= v);
        return b;
      },
      in: (col: string, vals: unknown[]) => {
        rows = rows.filter((r) => vals.includes(r[col]));
        return b;
      },
      not: (col: string) => {
        rows = rows.filter((r) => r[col] != null);
        return b;
      },
      limit: () => b,
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve({ data: rows, error: null }).then(res, rej),
    };
    return b;
  };
  return { from: (t: string) => build(t) } as never;
}

describe("批19A fetchMarketReference（30 天衰减窗口 + 流拍校正 + 时薪冷启动锚）", () => {
  const NOW = new Date("2026-12-16T00:00:00.000Z");
  const isoDaysAgo = (d: number) => new Date(NOW.getTime() - d * 86400_000).toISOString();

  it("真实成交样本：加权中位为 P市场，高流拍时 ×1.1", async () => {
    const demands: Row[] = [];
    const contracts: Row[] = [];
    const amounts = [100, 200, 300, 400, 500, 1000];
    for (let i = 0; i < 10; i++) {
      demands.push({ id: `d${i}`, title: "日常保洁上门单", status: i < 6 ? "OPEN" : "CANCELLED", created_at: isoDaysAgo(2) });
    }
    amounts.forEach((amount, i) => {
      contracts.push({
        id: `c${i}`,
        demand_id: `d${i}`,
        amount,
        fund_status: "SETTLED",
        created_at: isoDaysAgo(i === 5 ? 20 : 1),
      });
    });
    const ref = await fetchMarketReference(fakeSvc({ demands, contracts, profiles: [] }), "日常保洁", NOW);
    expect(ref?.source).toBe("contracts");
    expect(ref?.p50).toBe(300);
    expect(ref?.flowUplift).toBe(1.1);
    expect(ref?.marketYuan).toBe(330);
  });

  it("无成交样本回落期望时薪聚合锚（只出聚合中位）", async () => {
    const profiles: Row[] = [50, 60, 70, 80].map((v) => ({ expected_hourly_yuan: v, skills: ["日常保洁"] }));
    const ref = await fetchMarketReference(fakeSvc({ demands: [], contracts: [], profiles }), "日常保洁", NOW);
    expect(ref?.source).toBe("hourly_expectations");
    expect(ref?.hourlyMedian).toBe(65);
    expect(ref?.n).toBe(4);
  });
});
