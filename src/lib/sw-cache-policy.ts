/**
 * Service Worker 预缓存版本化策略（纯函数，浏览器/构建两侧同源可用）。
 * - 预缓存名由 manifest（含每项 revision）派生：任一资源版本变化即换代，
 *   activate 时旧世代（含历史无版本名与 serwist 托管预缓存）整代淘汰，
 *   杜绝新版 SW 继续喂旧 chunk/HTML 的跨部署脏缓存。
 */

export interface SwManifestEntry {
  url: string;
  revision?: string | null;
}

/** djb2 短哈希（32 位 → base36），只作缓存名世代标识，非安全用途。 */
function hash36(input: string): string {
  let h = 5381;
  for (let i = 0; i < input.length; i++) h = ((h << 5) + h + input.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** 由 manifest 派生当前世代预缓存名（空 manifest 回落固定世代，仍带版本形态）。 */
export function precacheCacheName(manifest: readonly SwManifestEntry[]): string {
  const seed = manifest
    .map((e) => `${e.url}@${e.revision ?? ""}`)
    .sort()
    .join("|");
  return `offline-precache-v${hash36(seed || "offline")}`;
}

/** 判定某缓存名是否已过期（历史固定名、旧世代自管名、serwist 托管预缓存）。 */
export function isStalePrecacheKey(key: string, currentPrecache: string, currentSerwistPrecache?: string | null): boolean {
  if (key === currentPrecache) return false;
  if (currentSerwistPrecache && key === currentSerwistPrecache) return false;
  if (key === "offline-precache") return true;
  if (key.startsWith("offline-precache-")) return true;
  if (key.startsWith("serwist-precache")) return true;
  return false;
}

/** 从现有缓存名清单挑出应淘汰者（运行时缓存 spatial-oto-* 不动）。 */
export function selectStaleCacheKeys(
  keys: readonly string[],
  currentPrecache: string,
  currentSerwistPrecache?: string | null,
): string[] {
  return keys.filter((k) => isStalePrecacheKey(k, currentPrecache, currentSerwistPrecache));
}

/** 开发态残留清理的缓存名匹配（与 layout 开发清理脚本同口径，共用考卷锁定）。 */
export function isDevStatusCacheKey(key: string): boolean {
  return key.startsWith("offline-precache") || key.startsWith("serwist-precache");
}
