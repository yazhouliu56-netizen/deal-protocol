/** 批12 定向邀约保护期：新单创建后 24 小时内仅目标服务方可接单，期满自动转公开大厅。 */
export const TARGET_PROTECTION_MS = 24 * 3600_000;

export function isTargetProtected(createdAtIso: string | null | undefined, nowMs: number): boolean {
  if (!createdAtIso) return false;
  const createdMs = Date.parse(createdAtIso);
  if (!Number.isFinite(createdMs)) return false;
  return nowMs < createdMs + TARGET_PROTECTION_MS;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normalizeUuid(v: unknown): string | null {
  return typeof v === "string" && UUID_RE.test(v.trim()) ? v.trim() : null;
}
