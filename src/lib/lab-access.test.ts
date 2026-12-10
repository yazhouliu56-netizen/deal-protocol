/** 4B /lab 门禁考卷。 */
import { describe, it, expect } from "vitest";
import { isLabAllowed } from "./lab-access";

describe("isLabAllowed", () => {
  it("开发环境放行（非管理员亦可）", () => {
    expect(isLabAllowed("development", false)).toBe(true);
    expect(isLabAllowed(undefined, false)).toBe(true);
  });

  it("生产环境仅管理员放行，访客/普通用户拦截", () => {
    expect(isLabAllowed("production", true)).toBe(true);
    expect(isLabAllowed("production", false)).toBe(false);
  });
});
