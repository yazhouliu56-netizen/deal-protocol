/**
 * 登录回跳目标（4A）：proxy 拦截时把原始路径塞进 ?next=，登录成功后精准回原页。
 * 只接受站内绝对路径（拒绝 //host 与 javascript: 等开放重定向）。
 */
export function sanitizeAuthNext(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const v = raw.trim();
  if (!v.startsWith("/") || v.startsWith("//")) return null;
  return v;
}

/** 优先 URL ?next=，其次本地存储标记（oto:workspace-next）。 */
export function resolveAuthNext(search: string, stored: string | null): string | null {
  try {
    const qs = search.startsWith("?") ? search.slice(1) : search;
    const fromUrl = sanitizeAuthNext(new URLSearchParams(qs).get("next"));
    if (fromUrl) return fromUrl;
  } catch {
    /* URL 解析失败走存储兜底 */
  }
  return sanitizeAuthNext(stored);
}

/** proxy 侧：原始路径 + 查询串拼成 next 值（search 不带问号）。 */
export function loginNextValue(pathname: string, searchWithout_q: string): string {
  return searchWithout_q ? `${pathname}?${searchWithout_q}` : pathname;
}
