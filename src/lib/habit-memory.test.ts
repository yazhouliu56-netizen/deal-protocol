import { describe, expect, it } from "vitest";
import { mergeHabitMemory, sanitizeHabitMemory } from "@/base/memory/profile";
import { loadHabitMemory, mergeAndSaveHabitMemory } from "./habit-memory";

describe("批13 习惯记忆净化（红线：不存位置/金额明细）", () => {
  it("只留白名单三键，地址与金额键一律丢弃", () => {
    const out = sanitizeHabitMemory({
      timePref: "明晚7点",
      priceSense: "save",
      noteHabit: "detailed",
      area: "幸福家园小区3栋502",
      budgetYuan: 3000,
      budget: 3000,
      exactAddress: "某某路123号",
    });
    expect(out).toEqual({ timePref: "明晚7点", priceSense: "save", noteHabit: "detailed" });
    expect("area" in out).toBe(false);
    expect("budgetYuan" in out).toBe(false);
  });

  it("非法枚举与超长值被拒/截断", () => {
    expect(sanitizeHabitMemory({ priceSense: "rich" })).toEqual({});
    expect(sanitizeHabitMemory({ noteHabit: "chatty" })).toEqual({});
    expect(sanitizeHabitMemory({ timePref: "x".repeat(40) }).timePref).toHaveLength(20);
    expect(sanitizeHabitMemory(null)).toEqual({});
    expect(sanitizeHabitMemory("明晚7点")).toEqual({});
  });

  it("合并语义：patch 覆盖 current 且双边净化", () => {
    expect(mergeHabitMemory({ timePref: "明晚7点", priceSense: "loose" }, { priceSense: "save", area: "x" })).toEqual({
      timePref: "明晚7点",
      priceSense: "save",
    });
  });

  it("落库层：读净化 + 合并写（假 svc 捕获更新行）", async () => {
    const updates: Record<string, unknown>[] = [];
    const svc = {
      from: () => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: { habit_memory: { timePref: "周六上午", evil: "x", priceSense: "bad" } },
              error: null,
            }),
          }),
        }),
        update: (row: Record<string, unknown>) => {
          updates.push(row);
          return { eq: async () => ({ error: null }) };
        },
      }),
    } as never;
    const loaded = await loadHabitMemory(svc, "u1");
    expect(loaded).toEqual({ timePref: "周六上午" });
    const next = await mergeAndSaveHabitMemory(svc, "u1", { noteHabit: "brief", budgetYuan: 999 });
    expect(next).toEqual({ timePref: "周六上午", noteHabit: "brief" });
    expect(updates[0].habit_memory).toEqual({ timePref: "周六上午", noteHabit: "brief" });
  });
});
