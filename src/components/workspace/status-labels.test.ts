/** 3C 状态文案纯函数考卷：人话标签 + 倒计时与差异值格式化。 */
import { describe, it, expect } from "vitest";
import {
  DEMAND_STATUS_LABELS,
  FUND_STATUS_LABELS,
  UNKNOWN_STATUS_LABEL,
  formatCountdown,
  formatDiffValue,
  payActionLabel,
  skillGateLabel,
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
    expect(FUND_STATUS_LABELS.PENDING_HELD).toContain("待付款到平台暂存");
    expect(FUND_STATUS_LABELS.HELD).toContain("平台暂存");
    expect(FUND_STATUS_LABELS.HELD).not.toContain("托管");
    expect(FUND_STATUS_LABELS.SETTLED).toBe("已结算");
  });

  it("实名状态人话化", () => {
    expect(verificationLabel("approved")).toBe("已实名认证");
    expect(verificationLabel(null)).toBe("未实名认证");
  });
});

describe("4A 黑话清零：技能准入与状态兜底", () => {
  it("高风险/需证照 → 通俗中文，无英文原码", () => {
    const out = skillGateLabel("CERT_REQUIRED", "high");
    expect(out).toBe("需补充资质证明");
    expect(out).not.toContain("CERT_REQUIRED");
  });

  it("可接单 → 通俗中文，无 OPEN 原码", () => {
    const out = skillGateLabel("OPEN", "low");
    expect(out).toBe("可接常规需求");
    expect(out).not.toContain("OPEN");
  });

  it("未知状态兜底为中文处理中文案", () => {
    expect(UNKNOWN_STATUS_LABEL).toBe("状态处理中");
  });
});

describe("4A 支付通道词面：mock 与真实通道分离", () => {
  it("mock 通道 → 模拟付款到平台暂存本地测试文案", () => {
    expect(payActionLabel(true, "200")).toContain("模拟付款到平台暂存");
    expect(payActionLabel(true, "200")).toContain("本地测试通道");
  });

  it("真实通道 → 全款付款到平台安全暂存，无'模拟'与黑话字样", () => {
    const out = payActionLabel(false, "200");
    expect(out).toContain("全款付款到平台安全暂存");
    expect(out).not.toContain("托管");
    expect(out).not.toContain("担保");
    expect(out).not.toContain("模拟");
    expect(out).toContain("¥200");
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
