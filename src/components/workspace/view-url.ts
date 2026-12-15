/** 双身份视角与 URL 同步（4B）：?view=demander|provider 双向绑定，刷新/返回不丢视角。 */
export type WorkspaceView = "demander" | "provider";

export function parseView(search: string): WorkspaceView | null {
  try {
    const qs = search.startsWith("?") ? search.slice(1) : search;
    const v = new URLSearchParams(qs).get("view");
    // 批14：?view=schedule 深链落到服务方视角（档期标签由 ProviderView 内部再读参数激活）
    if (v === "schedule") return "provider";
    return v === "provider" || v === "demander" ? v : null;
  } catch {
    return null;
  }
}

/** 把 view 写进查询串（保留 auth/next 等其它参数），返回完整 "pathname+search" 后缀用查询串（含 ?）。 */
export function applyViewToSearch(search: string, view: WorkspaceView): string {
  const qs = search.startsWith("?") ? search.slice(1) : search;
  const params = new URLSearchParams(qs);
  params.set("view", view);
  return `?${params.toString()}`;
}
