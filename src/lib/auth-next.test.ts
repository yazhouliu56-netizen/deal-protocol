/** 4A 登录回跳纯函数考卷：next 解析/消毒/拼接。 */
import { describe, it, expect } from "vitest";
import { loginNextValue, resolveAuthNext, sanitizeAuthNext } from "./auth-next";

describe("sanitizeAuthNext", () => {
  it("站内路径放行", () => {
    expect(sanitizeAuthNext("/workspace/contracts/abc")).toBe("/workspace/contracts/abc");
    expect(sanitizeAuthNext("/?view=provider")).toBe("/?view=provider");
  });

  it("协议相对/外站/空 一律拒绝", () => {
    expect(sanitizeAuthNext("//evil.example.com/x")).toBeNull();
    expect(sanitizeAuthNext("https://evil.example.com")).toBeNull();
    expect(sanitizeAuthNext("")).toBeNull();
    expect(sanitizeAuthNext(null)).toBeNull();
  });
});

describe("resolveAuthNext 优先级：URL next > 本地存储", () => {
  it("URL 带 next 时优先 URL", () => {
    const search = "?auth=open&next=" + encodeURIComponent("/workspace/contracts/c1");
    expect(resolveAuthNext(search, "/workspace")).toBe("/workspace/contracts/c1");
  });

  it("URL 无 next 时回落存储标记", () => {
    expect(resolveAuthNext("?auth=open", "/workspace")).toBe("/workspace");
  });

  it("两者皆无或皆非法 → null", () => {
    expect(resolveAuthNext("", null)).toBeNull();
    expect(resolveAuthNext("?next=" + encodeURIComponent("//evil.com"), "https://evil.com")).toBeNull();
  });
});

describe("loginNextValue 拼接", () => {
  it("无查询串只带路径；有查询串拼回", () => {
    expect(loginNextValue("/workspace", "")).toBe("/workspace");
    expect(loginNextValue("/workspace", "view=provider")).toBe("/workspace?view=provider");
  });
});
