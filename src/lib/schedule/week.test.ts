import { describe, expect, it } from "vitest";
import { buildWeekSchedule, type ScheduleBlock } from "./week";

describe("批14 档期周聚合 buildWeekSchedule", () => {
  const now = new Date(2026, 8, 1, 9, 0); // 2026-09-01 周二
  const blk = (id: string, startsAt: string, kind: ScheduleBlock["kind"] = "contract"): ScheduleBlock => ({
    id, title: `单${id}`, startsAt, kind,
  });

  it("未来 7 天分桶（含今天与第 7 天），窗外丢弃", () => {
    const days = buildWeekSchedule([
      blk("a", "2026-09-01T10:00:00"),
      blk("b", "2026-09-03T15:30:00", "recurring"),
      blk("c", "2026-09-07T09:00:00"), // 第 7 天（含今天共 7 天：1..7 日）
      blk("d", "2026-09-08T09:00:00"), // 窗外
      blk("e", "2026-08-31T09:00:00"), // 昨天窗外
      blk("f", "garbage"),
    ], now);
    expect(days).toHaveLength(7);
    expect(days[0].blocks.map((b) => b.id)).toEqual(["a"]);
    expect(days[2].blocks.map((b) => b.id)).toEqual(["b"]);
    expect(days[6].blocks.map((b) => b.id)).toEqual(["c"]);
    expect(days.flatMap((d) => d.blocks.map((b) => b.id))).toEqual(["a", "b", "c"]);
  });

  it("桶内按时刻升序，label 含星期", () => {
    const days = buildWeekSchedule([
      blk("late", "2026-09-02T18:00:00"),
      blk("early", "2026-09-02T08:00:00"),
    ], now);
    expect(days[1].blocks.map((b) => b.id)).toEqual(["early", "late"]);
    expect(days[0].label).toContain("周二");
    expect(days[0].dateKey).toBe("2026-09-01");
  });
});
