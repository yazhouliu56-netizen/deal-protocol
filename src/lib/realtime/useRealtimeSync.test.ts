import { describe, it, expect } from "vitest";
import { realtimeBindings } from "./useRealtimeSync";

describe("realtimeBindings（模块6 P0 回归锁）", () => {
  it("table/filter/event 原样精确透传（旧拼接解码曾把 table 变成整串）", () => {
    const b = realtimeBindings([
      { table: "contract_messages", filter: "contract_id=eq.c-123", event: "INSERT" },
      { table: "demands", filter: "demander_id=eq.u-1" },
      { table: "demand_quotes" },
    ]);
    expect(b[0]).toEqual({
      event: "INSERT",
      schema: "public",
      table: "contract_messages",
      filter: "contract_id=eq.c-123",
    });
    expect(b[1].table).toBe("demands");
    expect(b[1].filter).toBe("demander_id=eq.u-1");
    expect(b[1].event).toBe("*");
    expect(b[2]).toEqual({ event: "*", schema: "public", table: "demand_quotes" });
    expect("filter" in b[2]).toBe(false);
  });

  it("含冒号的 filter 不会被截断或污染 table", () => {
    const b = realtimeBindings([{ table: "milestone_schedules", filter: "contract_id=eq.a:b" }]);
    expect(b[0].table).toBe("milestone_schedules");
    expect(b[0].filter).toBe("contract_id=eq.a:b");
  });
});
