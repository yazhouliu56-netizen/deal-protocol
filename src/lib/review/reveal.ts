import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

/**
 * 模块7 评价统一助手（order_reviews 为唯一权威源）：
 * - 双盲：提交后 blind 态；双方都评完立即同时揭晓，或 reveal_at 到期自动揭晓（读时惰性翻转）；
 * - 信用只在揭晓那一刻应用一次（credit_applied 幂等）：5★+2 / 4★+1 / 3★0 / 2★−3 / 1★−5，
 *   全站统一 0–100 标尺，并落 credit_events 明细行。
 * - 本文件供现役合同互评接口、遗留 /api/reviews 与名片读口共用，杜绝三表分叉。
 */

export const REVIEW_CREDIT_DELTA: Record<number, number> = { 5: 2, 4: 1, 3: 0, 2: -3, 1: -5 };
export const REVIEW_REVEAL_WINDOW_DAYS = 14;

/** 星级 → 主观好评口径的近似勾数（好评率门槛 passed>=2：4★+ 记好评）。 */
export function starToPassedCount(rating: number): number {
  if (rating >= 5) return 3;
  if (rating >= 4) return 2;
  if (rating >= 3) return 1;
  return 0;
}

export function reviewRevealAt(from: Date = new Date()): string {
  return new Date(from.getTime() + REVIEW_REVEAL_WINDOW_DAYS * 86400_000).toISOString();
}

interface ReviewRowLike {
  id: string;
  contract_id: string;
  reviewer_id: string;
  reviewee_id: string;
  rating: number | null;
  blind_state: string | null;
  reveal_at: string | null;
  credit_applied?: boolean | null;
  comment?: string | null;
  reviewee_reply?: string | null;
  replied_at?: string | null;
  created_at?: string | null;
}

/** 揭晓时应用一次信用（幂等：credit_applied 已置位直接跳过）。 */
export async function applyReviewCredit(svc: Svc, row: ReviewRowLike): Promise<void> {
  if (row.credit_applied) return;
  const rating = Number(row.rating ?? 3);
  const delta = REVIEW_CREDIT_DELTA[rating] ?? 0;
  const { data: prof } = await svc
    .from("profiles")
    .select("credit_score")
    .eq("id", row.reviewee_id)
    .maybeSingle();
  const before = Number((prof as { credit_score?: number } | null)?.credit_score ?? 100);
  const boosted = Math.min(100, Math.max(0, before + delta));
  const appliedDelta = Math.round((boosted - before) * 100) / 100;
  await svc.from("profiles").update({ credit_score: boosted }).eq("id", row.reviewee_id);
  await svc
    .from("credit_events")
    .insert({
      user_id: row.reviewee_id,
      dimension: "review",
      delta: appliedDelta,
      previous_score: before,
      new_score: boosted,
      // 批15 信息迷雾：理由脱敏（不含单笔星级明文，防被评方逐笔反推）；delta 数值列保留供内部审计
      reason: "合同评价（批次汇总）",
      category: "review",
    })
    .then(() => {}, () => {});
  await svc.from("order_reviews").update({ credit_applied: true }).eq("id", row.id);
}

/**
 * 惰性揭晓：双方齐评 → 立即全揭晓；单方但 reveal_at 到期 → 揭晓。新翻转的行同步应用信用。
 * 返回最新全行（调用方据此决定可见性）。
 */
export async function revealContractReviews<T extends ReviewRowLike>(
  svc: Svc,
  contractId: string,
  now: Date = new Date(),
): Promise<T[]> {
  const { data } = await svc.from("order_reviews").select("*").eq("contract_id", contractId);
  const rows = (data ?? []) as T[];
  if (rows.length === 0) return rows;
  const reviewers = new Set(rows.map((r) => r.reviewer_id));
  const mutual = reviewers.size >= 2;
  const nowMs = now.getTime();
  const flipped: T[] = [];
  for (const r of rows) {
    const expired = r.reveal_at != null && Date.parse(r.reveal_at) <= nowMs;
    if (r.blind_state === "blind" && (mutual || expired)) {
      const { data: upd } = await svc
        .from("order_reviews")
        .update({ blind_state: "revealed" })
        .eq("id", r.id)
        .eq("blind_state", "blind")
        .select("*")
        .maybeSingle();
      const next = (upd as T | null) ?? r;
      (r as ReviewRowLike).blind_state = "revealed";
      flipped.push(next);
    }
  }
  for (const r of flipped) {
    await applyReviewCredit(svc, r);
  }
  return rows;
}
