import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

/**
 * 批19A 延迟评价冷静期（防当面强迫好评）：
 * - 线下上门单：结算后 2 小时锁定评价；纯线上远程单：30 分钟；
 * - 存量/列缺失（null）视为已解锁（不误锁老数据，宪法 #10）；
 * - 线上线下判定：terms.onlineOnly/isRemote 优先，次之 protocols.category_fields.bizParams.onlineOnly。
 */
export const REVIEW_COOLDOWN_OFFLINE_MS = 2 * 3_600_000;
export const REVIEW_COOLDOWN_ONLINE_MS = 30 * 60_000;

export function reviewUnlockAtFor(nowMs: number, isRemote: boolean): string {
  return new Date(nowMs + (isRemote ? REVIEW_COOLDOWN_ONLINE_MS : REVIEW_COOLDOWN_OFFLINE_MS)).toISOString();
}

/** 解锁时刻的下一刻即可评价；null/非法 = 不锁定（存量兼容）。 */
export function isReviewUnlocked(unlockAt: string | null | undefined, nowMs: number = Date.now()): boolean {
  if (!unlockAt) return true;
  const t = Date.parse(unlockAt);
  return !Number.isFinite(t) || nowMs >= t;
}

/** 从已加载对象里读远程标记（terms 或 bizParams 二选一喂入）。 */
export function readRemoteFlag(terms: unknown, bizParams?: unknown): boolean {
  const t = (terms ?? null) as { onlineOnly?: unknown; isRemote?: unknown } | null;
  if (t && typeof t === "object" && (t.onlineOnly === true || t.isRemote === true)) return true;
  const b = (bizParams ?? null) as { onlineOnly?: unknown; isRemote?: unknown } | null;
  if (b && typeof b === "object" && (b.onlineOnly === true || b.isRemote === true)) return true;
  return false;
}

/**
 * 解析合同是否纯线上：先用调用方已加载的 terms/demandId 提示，缺失时直查 contracts→protocols。
 * 任何查询异常都回 false（线下更长冷静期，保守方向）。
 */
export async function resolveContractIsRemote(
  svc: Svc,
  contractId: string,
  hints?: { terms?: unknown; demandId?: string | null },
): Promise<boolean> {
  try {
    let terms = hints?.terms;
    let demandId = hints?.demandId ?? null;
    if (terms === undefined || !demandId) {
      const { data } = await svc.from("contracts").select("terms, demand_id").eq("id", contractId).maybeSingle();
      const row = data as { terms?: unknown; demand_id?: string | null } | null;
      if (row) {
        if (terms === undefined) terms = row.terms;
        if (!demandId) demandId = row.demand_id ?? null;
      }
    }
    if (readRemoteFlag(terms)) return true;
    if (!demandId) return false;
    // 协议行经 demands.protocol_id 中转（protocols.id），bizParams.onlineOnly 为线上标记权威源
    const { data: dem } = await svc.from("demands").select("protocol_id").eq("id", demandId).maybeSingle();
    const protoId = (dem as { protocol_id?: string | null } | null)?.protocol_id;
    if (!protoId) return false;
    const { data: proto } = await svc
      .from("protocols")
      .select("category_fields")
      .eq("id", protoId)
      .maybeSingle();
    const bp = ((proto as { category_fields?: { bizParams?: unknown } } | null)?.category_fields ?? {}).bizParams;
    return readRemoteFlag(null, bp);
  } catch {
    return false;
  }
}

/** 三条结算路径共用：进入 SETTLED 时写入 review_unlock_at 的补丁对象。 */
export async function reviewUnlockPatch(
  svc: Svc,
  contractId: string,
  nowMs: number = Date.now(),
  hints?: { terms?: unknown; demandId?: string | null },
): Promise<{ review_unlock_at: string }> {
  const isRemote = await resolveContractIsRemote(svc, contractId, hints);
  return { review_unlock_at: reviewUnlockAtFor(nowMs, isRemote) };
}
