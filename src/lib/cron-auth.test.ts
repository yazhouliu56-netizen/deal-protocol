import { describe, it, expect } from "vitest";
import { checkCronAuth } from "./cron-auth";

describe("checkCronAuth（cron fail-closed）", () => {
  it("未配置 CRON_SECRET → 503，Bearer undefined 绝不放行", () => {
    expect(checkCronAuth("Bearer undefined", undefined)).toEqual({
      authorized: false, status: 503, reason: "missing_secret",
    });
    expect(checkCronAuth("Bearer undefined", "")).toMatchObject({ status: 503 });
    expect(checkCronAuth("Bearer x", "   ")).toMatchObject({ status: 503 });
    expect(checkCronAuth("Bearer undefined", "undefined")).toMatchObject({ status: 503 });
    expect(checkCronAuth(null, undefined)).toMatchObject({ status: 503 });
  });

  it("密钥已配置但令牌缺失/错误 → 401", () => {
    expect(checkCronAuth(null, "s3cret")).toMatchObject({ status: 401, reason: "bad_token" });
    expect(checkCronAuth("Bearer wrong", "s3cret")).toMatchObject({ status: 401 });
    expect(checkCronAuth("s3cret", "s3cret")).toMatchObject({ status: 401 });
    expect(checkCronAuth("Bearer s3cret ", "s3cret")).toMatchObject({ status: 401 });
  });

  it("正确 Bearer → 放行", () => {
    expect(checkCronAuth("Bearer s3cret", "s3cret")).toEqual({ authorized: true });
  });
});
