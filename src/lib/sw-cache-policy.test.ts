/** SW 版本化清理考卷：世代名派生、旧缓存淘汰、开发态解绑与配置门控源码守卫。 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isDevStatusCacheKey, isStalePrecacheKey, precacheCacheName, selectStaleCacheKeys } from "./sw-cache-policy";

describe("precacheCacheName 世代派生", () => {
  it("同 manifest 同名、任意 revision/url 变化即换代", () => {
    const a = [{ url: "/_next/static/a.js", revision: "r1" }, { url: "/offline", revision: null }];
    expect(precacheCacheName(a)).toBe(precacheCacheName([...a].reverse()));
    expect(precacheCacheName(a)).toMatch(/^offline-precache-v[0-9a-z]+$/);
    expect(precacheCacheName(a)).not.toBe(precacheCacheName([{ ...a[0], revision: "r2" }, a[1]]));
    expect(precacheCacheName(a)).not.toBe(precacheCacheName([{ ...a[0], url: "/_next/static/b.js" }, a[1]]));
  });

  it("空 manifest 仍回落版本化名（杜绝无版本固定名复活）", () => {
    expect(precacheCacheName([])).toMatch(/^offline-precache-v[0-9a-z]+$/);
    expect(precacheCacheName([])).not.toBe("offline-precache");
  });
});

describe("selectStaleCacheKeys 世代淘汰", () => {
  it("历史固定名/旧世代/serwist 托管淘汰，当前世代与运行时缓存保留", () => {
    const cur = precacheCacheName([{ url: "/a.js", revision: "r9" }]);
    const keys = ["offline-precache", "offline-precache-vold", cur, "serwist-precache-v2", "spatial-oto-runtime", "spatial-oto-v1-x"];
    expect(selectStaleCacheKeys(keys, cur)).toEqual(["offline-precache", "offline-precache-vold", "serwist-precache-v2"]);
    expect(isStalePrecacheKey(cur, cur)).toBe(false);
    expect(isStalePrecacheKey("serwist-precache-v2", cur, "serwist-precache-v2")).toBe(false);
  });

  it("开发态清理匹配：仅认 offline/serwist 预缓存前缀", () => {
    expect(isDevStatusCacheKey("offline-precache-vx")).toBe(true);
    expect(isDevStatusCacheKey("serwist-precache-v2")).toBe(true);
    expect(isDevStatusCacheKey("spatial-oto-runtime")).toBe(false);
  });
});

describe("开发态解绑与配置门控（源码守卫）", () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const layoutSrc = read("../app/layout.tsx");
  const configSrc = read("../../next.config.ts");
  const swSrc = read("../app/sw.ts");

  it("next.config：Serwist 仅生产 + register:false 单入口 + /sw.js 禁缓存头", () => {
    expect(configSrc).toContain('disable: process.env.NODE_ENV !== "production"');
    expect(configSrc).toContain("register: false");
    expect(configSrc).toContain('source: "/sw.js"');
    expect(configSrc).toContain("no-cache, no-store, must-revalidate");
  });

  it("layout：生产注册、开发注销残留 SW 并清预缓存（NODE_ENV 门控）", () => {
    expect(layoutSrc).toContain('process.env.NODE_ENV === "production"');
    expect(layoutSrc).toContain("getRegistrations()");
    expect(layoutSrc).toContain("unregister()");
    expect(layoutSrc).toContain("offline-precache");
    expect(layoutSrc).toContain("serwist-precache");
    // 无条件注册旧形态不得复存在
    expect(layoutSrc).not.toContain("navigator.serviceWorker.register('/sw.js', { scope: '/' }); }`}");
  });

  it("sw.ts：预缓存名走版本化派生、activate 淘汰旧世代、合成 503 禁存", () => {
    expect(swSrc).toContain("precacheCacheName(MANIFEST)");
    expect(swSrc).toContain("selectStaleCacheKeys(keys, PRECACHE)");
    expect(swSrc).not.toContain('const PRECACHE = "offline-precache"');
    expect(swSrc).toContain('"Cache-Control": "no-store"');
    expect(swSrc).toContain("resp.status === 200");
  });
});
