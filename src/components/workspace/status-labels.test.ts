/** 3C 状态文案纯函数考卷：人话标签 + 倒计时与差异值格式化。 */
import { describe, it, expect } from "vitest";
import {
  DEMAND_STATUS_LABELS,
  FUND_STATUS_LABELS,
  formatCountdown,
  formatDiffValue,
  verificationLabel,
} from "./status-labels";

describe("状态标签全覆盖（后端枚举不裸奔到界面）", () => {
  it("需求状态含 OPEN/BOOKED/ASSIGNED/COMPLETED 中文", () => {
    expect(DEMAND_STATUS_LABELS.OPEN).toContain("待接单");
    expect(DEMAND_STATUS_LABELS.BOOKED).toContain("预约");
    expect(DEMAND_STATUS_LABELS.ASSIGNED).toContain("已接单");
    expect(DEMAND_STATUS_LABELS.COMPLETED).toContain("完工");
  });

  it("资金状态含 PENDING_HELD/HELD/SETTLED", () => {
    expect(FUND_STATUS_LABELS.PENDING_HELD).toContain("待付款");
    expect(FUND_STATUS_LABELS.HELD).toContain("托管");
    expect(FUND_STATUS_LABELS.SETTLED).toBe("已结算");
  });

  it("实名状态人话化", () => {
    expect(verificationLabel("approved")).toBe("已实名认证");
    expect(verificationLabel(null)).toBe("未实名认证");
  });
});

describe("formatCountdown", () => {
  it("秒级：1分5秒 → 01:05", () => {
    expect(formatCountdown(65_000)).toBe("01:05");
  });

  it("天级：2天3小时 → 含天与小时", () => {
    const out = formatCountdown((2 * 86400 + 3 * 3600) * 1000);
    expect(out).toContain("2天");
    expect(out).toContain("3小时");
  });

  it("负值/NaN → 已超时", () => {
    expect(formatCountdown(-1)).toBe("已超时");
    expect(formatCountdown(Number.NaN)).toBe("已超时");
  });
});

describe("formatDiffValue", () => {
  it("分期数组摘要含标题/权重/金额", () => {
    const s = formatDiffValue([{ title: "上门", weightPct: 40, amountYuan: 80 }]);
    expect(s).toContain("上门");
    expect(s).toContain("40%");
    expect(s).toContain("¥80");
  });

  it("null → （空），字符串直示", () => {
    expect(formatDiffValue(null)).toBe("（空）");
    expect(formatDiffValue("周六上午")).toBe("周六上午");
  });
});
