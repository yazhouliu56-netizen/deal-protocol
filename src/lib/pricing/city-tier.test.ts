import { describe, it, expect } from "vitest";
import { cityTierFromText } from "./city-tier";

describe("cityTierFromText（模块10 城市能级反查）", () => {
  it("一线城市文本 → tier1", () => {
    expect(cityTierFromText("深圳·南山区")).toBe("tier1");
    expect(cityTierFromText("上海市静安寺")).toBe("tier1");
  });
  it("二线城市文本 → tier2", () => {
    expect(cityTierFromText("成都市锦江区")).toBe("tier2");
    expect(cityTierFromText("望京在杭州")).toBe("tier2");
  });
  it("无城市语境文本 → undefined（不臆测）", () => {
    expect(cityTierFromText("幸福家园3号楼")).toBeUndefined();
    expect(cityTierFromText("")).toBeUndefined();
  });
  it("其他城市语境 → tier3", () => {
    expect(cityTierFromText("洛阳市瀍河区")).toBe("tier3");
  });
});
