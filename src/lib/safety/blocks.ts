import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

/**
 * 批15 双向拉黑 helpers（user_blocks）：
 * 任一方向存在记录即视为该配对被屏蔽（匹配/大厅/报价/复约/聊天/门牌五处共用同一判定）。
 */
export async function isBlockedEither(svc: Svc, a: string, b: string): Promise<boolean> {
  if (!a || !b || a === b) return false;
  try {
    const [{ data: d1 }, { data: d2 }] = await Promise.all([
      svc.from("user_blocks").select("id").eq("blocker_id", a).eq("blocked_id", b).maybeSingle(),
      svc.from("user_blocks").select("id").eq("blocker_id", b).eq("blocked_id", a).maybeSingle(),
    ]);
    return !!d1 || !!d2;
  } catch {
    return false;
  }
}

/** 我拉黑的人（blocker = 我）。 */
export async function listMyBlockedIds(svc: Svc, userId: string): Promise<string[]> {
  try {
    const { data } = await svc.from("user_blocks").select("blocked_id").eq("blocker_id", userId).limit(500);
    return ((data ?? []) as Array<{ blocked_id: string }>).map((r) => String(r.blocked_id));
  } catch {
    return [];
  }
}

/**
 * 与某用户互斥的候选集：我拉黑的 + 拉黑我的（matcher 推前过滤与大厅屏蔽共用）。
 * 查询失败回空集（不误伤派单，#10）。
 */
export async function loadBlockedPairIds(svc: Svc, userId: string, candidateIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!userId || candidateIds.length === 0) return out;
  try {
    const [{ data: mine }, { data: theirs }] = await Promise.all([
      svc.from("user_blocks").select("blocked_id").eq("blocker_id", userId).in("blocked_id", candidateIds),
      svc.from("user_blocks").select("blocker_id").eq("blocked_id", userId).in("blocker_id", candidateIds),
    ]);
    for (const r of (mine ?? []) as Array<{ blocked_id: string }>) out.add(String(r.blocked_id));
    for (const r of (theirs ?? []) as Array<{ blocker_id: string }>) out.add(String(r.blocker_id));
  } catch {
    return out;
  }
  return out;
}
