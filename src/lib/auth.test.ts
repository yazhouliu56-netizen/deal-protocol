/**
 * H12 修复考卷：auth cookie 名按 SUPABASE_URL 主机名动态派生——
 * 云端与历史硬编码值字节等价，本地 127/localhost 各自正确派生；
 * token 提取只认派生名，错名 cookie 不被采信。
 */
import { describe, it, expect } from "vitest";
import { sbCookieName, extractAccessToken } from "./auth";

describe("sbCookieName 动态派生（H12）", () => {
  it("云端 URL 与历史硬编码 sb-eixqnwaxcnwtxiizmdfs-auth-token 字节等价", () => {
    expect(sbCookieName("https://eixqnwaxcnwtxiizmdfs.supabase.co")).toBe(
      "sb-eixqnwaxcnwtxiizmdfs-auth-token",
    );
  });

  it("本地 127.0.0.1 → sb-127-auth-token（与 @supabase/ssr 派生一致）", () => {
    expect(sbCookieName("http://127.0.0.1:54321")).toBe("sb-127-auth-token");
  });

  it("本地 localhost → sb-localhost-auth-token", () => {
    expect(sbCookieName("http://localhost:54321")).toBe("sb-localhost-auth-token");
  });

  it("无法解析的 URL 回落本地名（不抛错）", () => {
    expect(sbCookieName("not-a-url")).toBe("sb-127-auth-token");
  });
});

describe("extractAccessToken 按派生名提取", () => {
  const payload = Buffer.from(JSON.stringify({ access_token: "tok-123" })).toString("base64");
  const cookieStr = `other=1; sb-127-auth-token=base64-${payload}; theme=dark`;

  it("派生名命中 → 取出 access_token", () => {
    expect(extractAccessToken(cookieStr, "sb-127-auth-token")).toBe("tok-123");
  });

  it("错名（云端硬编码名）→ null，不误采信本地 cookie", () => {
    expect(extractAccessToken(cookieStr, "sb-eixqnwaxcnwtxiizmdfs-auth-token")).toBeNull();
  });
});
