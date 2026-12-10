/** 4A 个人页诚实化考卷：认证徽章只认真实状态，不再恒亮。 */
import { describe, it, expect } from "vitest";
import { buildVerificationItems, isVerificationApproved } from "./verification-items";

describe("buildVerificationItems 真实状态映射", () => {
  it("approved → 已认证(done)", () => {
    const items = buildVerificationItems("approved");
    expect(items).toHaveLength(1);
    expect(items[0].done).toBe(true);
    expect(items[0].hint).toBe("已认证");
    expect(isVerificationApproved("approved")).toBe(true);
  });

  it("pending → 审核中(未完成)", () => {
    const items = buildVerificationItems("pending");
    expect(items[0].done).toBe(false);
    expect(items[0].hint).toContain("审核中");
  });

  it("rejected/unverified/null → 未完成并提示重新提交/未认证", () => {
    expect(buildVerificationItems("rejected")[0].done).toBe(false);
    expect(buildVerificationItems("rejected")[0].hint).toContain("重新提交");
    expect(buildVerificationItems("unverified")[0].hint).toBe("未认证");
    expect(buildVerificationItems(null)[0].done).toBe(false);
    expect(buildVerificationItems(undefined)[0].done).toBe(false);
    expect(isVerificationApproved(null)).toBe(false);
  });
});
