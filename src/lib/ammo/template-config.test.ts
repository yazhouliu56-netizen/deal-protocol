import { describe, it, expect } from "vitest";
import { pricingConfigToBase } from "./template-config";

describe("pricingConfigToBase（模块9 模板定价折算）", () => {
  it("合法配置原样折算（含地板与单位时长）", () => {
    const b = pricingConfigToBase(
      { minYuan: 120, maxYuan: 240, recYuan: 160, floorYuan: 60, unitMinutes: 60 },
      "上门按摩",
    );
    expect(b).toMatchObject({ min: 120, max: 240, rec: 160, floorYuan: 60, unitMinutes: 60, label: "上门按摩" });
  });

  it("核心三值缺失回 null（静态词表兜底）", () => {
    expect(pricingConfigToBase({}, "x")).toBeNull();
    expect(pricingConfigToBase(null, "x")).toBeNull();
    expect(pricingConfigToBase({ minYuan: 10 }, "x")).toBeNull();
  });

  it("数值越界自动钳正（min>rec 时收敛）", () => {
    const b = pricingConfigToBase({ minYuan: 500, maxYuan: 100, recYuan: 300 }, "x");
    expect(b?.min).toBeLessThanOrEqual(300);
    expect(b?.max).toBeGreaterThanOrEqual(300);
  });
});
