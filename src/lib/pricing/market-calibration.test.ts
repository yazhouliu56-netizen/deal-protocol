import { describe, it, expect } from "vitest";
import { percentileOf, summarizeMarket } from "./market-calibration";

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
