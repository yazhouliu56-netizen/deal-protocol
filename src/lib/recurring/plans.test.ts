import { describe, expect, it } from "vitest";
import { nextRunDate, normalizeRecurringConfig } from "./plans";

describe("批12 周期配置归一与下期日期", () => {
  it("合法配置通过；越界/非法回 null", () => {
    expect(normalizeRecurringConfig({ frequency: "weekly", totalCycles: 4 })).toEqual({ frequency: "weekly", totalCycles: 4 });
    expect(normalizeRecurringConfig({ frequency: "monthly", totalCycles: 12 })).toEqual({ frequency: "monthly", totalCycles: 12 });
    expect(normalizeRecurringConfig({ frequency: "daily", totalCycles: 4 })).toBeNull();
    expect(normalizeRecurringConfig({ frequency: "weekly", totalCycles: 1 })).toBeNull();
    expect(normalizeRecurringConfig({ frequency: "weekly", totalCycles: 13 })).toBeNull();
    expect(normalizeRecurringConfig({ enabled: false, frequency: "weekly", totalCycles: 4 })).toBeNull();
    expect(normalizeRecurringConfig(null)).toBeNull();
    expect(normalizeRecurringConfig("weekly")).toBeNull();
  });

  it("nextRunDate：周/双周/月进位（含月末钳制）", () => {
    expect(nextRunDate("weekly", new Date(2026, 0, 5)).getDate()).toBe(12);
    expect(nextRunDate("biweekly", new Date(2026, 0, 5)).getDate()).toBe(19);
    const m = nextRunDate("monthly", new Date(2026, 0, 31));
    expect(m.getMonth()).toBe(1);
    expect(m.getDate()).toBe(28);
  });
});
