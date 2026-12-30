import { describe, expect, it } from "vitest";
import { planSupplyRows } from "./supply-sync";

describe("批11 供给池规划：3 标签上限/类目映射/保留坐标在线/陈旧行清理", () => {
  it("标签映射到标准类目并合并同类目，无坐标先建行、默认在线", () => {
    const plan = planSupplyRows(
      ["日常保洁", "保洁", "收纳整理", "家电维修"],
      (t) => (t === "保洁" ? "日常保洁" : t),
      [],
      {},
    );
    // 上限 3：前 3 个标签入池（第 4 个家电维修被截断），同类目合并为一行
    expect(plan.rows.map((r) => r.category)).toEqual(["日常保洁", "收纳整理"]);
    expect(plan.rows[0].skills).toEqual(["日常保洁", "保洁"]);
    expect(plan.rows[0].isOnline).toBe(true);
    expect(plan.rows[0].currentLocation).toBeNull();
    expect(plan.staleCategories).toEqual([]);
  });

  it("保留既有行坐标与离线态；档案坐标优先回填", () => {
    const existing = [{ category: "日常保洁", is_online: false, current_location: "POINT(104 30)" }];
    const plan = planSupplyRows(["日常保洁"], (t) => t, existing, {});
    expect(plan.rows[0].isOnline).toBe(false);
    expect(plan.rows[0].currentLocation).toBe("POINT(104 30)");
    const withProfile = planSupplyRows(["日常保洁"], (t) => t, existing, { latitude: 30.66, longitude: 104.06 });
    expect(withProfile.rows[0].currentLocation).toBe("POINT(104.06 30.66)");
  });

  it("类目变更后陈旧行列入删除", () => {
    const existing = [
      { category: "日常保洁", is_online: true, current_location: null },
      { category: "家电维修", is_online: true, current_location: null },
    ];
    const plan = planSupplyRows(["家电维修"], (t) => t, existing, {});
    expect(plan.rows.map((r) => r.category)).toEqual(["家电维修"]);
    expect(plan.staleCategories).toEqual(["日常保洁"]);
  });

  it("档案 is_online=false 时新建行也保持离线", () => {
    const plan = planSupplyRows(["日常保洁"], (t) => t, [], { isOnline: false });
    expect(plan.rows[0].isOnline).toBe(false);
  });

  it("第 5 批双在线统一：档案 is_online=true 可复活供给池沉睡行（旧单向不可复活已修复）", () => {
    const existing = [{ category: "日常保洁", is_online: false, current_location: "POINT(104 30)" }];
    const revived = planSupplyRows(["日常保洁"], (t) => t, existing, { isOnline: true });
    expect(revived.rows[0].isOnline).toBe(true);
    // 档案无布尔值时保留供给池既有态（SOS 双写下线不被同步误复活）
    const kept = planSupplyRows(["日常保洁"], (t) => t, existing, {});
    expect(kept.rows[0].isOnline).toBe(false);
  });
});
