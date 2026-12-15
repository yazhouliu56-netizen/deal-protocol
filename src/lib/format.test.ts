import { describe, expect, it } from "vitest";
import { formatYuan, formatDateTime, formatShortDate } from "./format";

describe("批14 共享格式化原语 format.ts", () => {
  it("formatYuan 两位小数且与旧内联逐字一致", () => {
    expect(formatYuan(12)).toBe("¥12.00");
    expect(formatYuan(12.5)).toBe("¥12.50");
    expect(formatYuan(0)).toBe("¥0.00");
    expect(formatYuan(-3.456)).toBe("¥-3.46");
    expect(formatYuan(null)).toBe("¥0.00");
    expect(formatYuan(undefined)).toBe("¥0.00");
    expect(formatYuan("88.1")).toBe("¥88.10");
  });

  it("日期格式化：合法出 zh-CN、非法回落 —", () => {
    const iso = "2026-09-01T12:00:00+08:00";
    expect(formatDateTime(iso)).toContain("2026");
    expect(formatDateTime(iso)).toContain("12:00");
    expect(formatDateTime("garbage")).toBe("—");
    expect(formatDateTime(null)).toBe("—");
    expect(formatShortDate(iso)).toMatch(/09\/01|9月1日/);
    expect(formatShortDate(undefined)).toBe("—");
  });
});
