/** 截图体验刀考卷：底部信任细字分场景大白话、无技术黑话。 */
import { describe, expect, it } from "vitest";
import { cabinTrustLineFor } from "./cabinTrustLine";

describe("cabinTrustLineFor", () => {
  it("居家线下场景", () => {
    const t = cabinTrustLineFor("home", false);
    expect(t).toContain("验收后放款");
    expect(t).toContain("实名隐私严格保密");
    expect(t).toContain("结案 24h 自动隐门牌");
    expect(t).toContain("线下服务行程守护");
    expect(t).not.toContain("AES");
  });

  it("纯线上场景（大卡或纯线上开关任一命中）", () => {
    for (const t of [cabinTrustLineFor("online", false), cabinTrustLineFor("home", true)]) {
      expect(t).toContain("成果验收后放款");
      expect(t).toContain("防盗预览与 3 次免费修改");
      expect(t).not.toContain("到达现场");
      expect(t).not.toContain("AES");
      expect(t).not.toContain("线下服务行程守护");
    }
  });

  it("搭子场景优先于纯线上开关", () => {
    const t = cabinTrustLineFor("buddy", true);
    expect(t).toBe("0 佣金互助搭子 · 实名隐私严格保密 · 行程安全守护");
  });
});
