import { describe, expect, it } from "vitest";
import { DEFAULT_COMMISSION_POLICY } from "@/base/pricing/commission";
import { hallCardArea, hallNetPreviewFor } from "./net-preview";

describe("大厅卡面预计到手试算（纯函数，与弹窗同源）", () => {
  it("无策略回落扁平佣金率：200 元 × 10% → 净得 180", () => {
    const r = hallNetPreviewFor({ title: "跑腿", commissionRate: 0.1 }, 200, null);
    expect(r.fee).toBe(20);
    expect(r.net).toBe(180);
    expect(r.rate).toBe(0.1);
  });

  it("有四维策略走引擎试算：纯线上 1000 元基础费率 8% 档，净得低于金额且费率非零", () => {
    const r = hallNetPreviewFor(
      { title: "设计海报", valueType: "online" as never },
      1000,
      DEFAULT_COMMISSION_POLICY,
    );
    expect(r.fee).toBeGreaterThan(0);
    expect(r.net).toBeCloseTo(1000 - r.fee, 2);
    expect(r.rate).toBeGreaterThan(0);
  });

  it("金额为 0 时费用为 0（不出现负净得误导）", () => {
    const r = hallNetPreviewFor({ title: "跑腿", commissionRate: 0.1 }, 0, DEFAULT_COMMISSION_POLICY);
    expect(r.fee).toBe(0);
  });
});

describe("大厅卡面区位兜底", () => {
  it("优先列表脱敏 area", () => {
    expect(hallCardArea({ area: "幸福家园附近", protocol_id: "p1" }, { p1: "其他商圈附近" })).toBe("幸福家园附近");
  });

  it("无 area 时回落协议映射", () => {
    expect(hallCardArea({ area: null, protocol_id: "p1" }, { p1: "望京附近" })).toBe("望京附近");
  });

  it("都没有时兜底「同城服务」保底文案", () => {
    expect(hallCardArea({ area: null, protocol_id: null }, {})).toBe("同城服务");
    expect(hallCardArea({}, {})).toBe("同城服务");
  });
});
