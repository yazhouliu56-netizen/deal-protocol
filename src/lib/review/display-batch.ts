import type { SupabaseClient } from "@supabase/supabase-js";
import { revealAt as jitteredReleaseAt } from "@/base/trust/review-privacy";
import { subjectiveGoodRate } from "@/base/trust/bayesian-rating";
import { isDisplayBatchDue } from "@/lib/safety/policy";

type Svc = SupabaseClient;

/**
 * 批15 评价展示批次引擎（信息迷雾）：
 * - 内部真分实时：order_reviews 已揭晓即刻入选 pending 池，matcher/贝叶斯照常实时读（不受本引擎影响）；
 * - 对外展示批次化：某用户待上墙 ≥5 条（k 门）或最老一条超 14 天 → 生成一批快照
 *   （avg_rating/review_count/good_rate/credit_display），visible_at = now + 随机 3~7 天（复活 R4 抖动）；
 * - 到期后批次内评价才准上墙：读取方按 visible_at 过滤、乱序、只留月份桶。
 * 由 cron check-timeouts 每日段调用；失败不阻断（#10）。
 */
export interface ReviewDisplaySnapshot {
  avgRating: number;
  reviewCount: number;
  goodRate: number | null;
  creditDisplay: number;
  visibleAt: string;
  /** 批18 三维口碑均值（守时守约/专业技能/规范整洁；无分项数据为 null）。 */
  avgPunctuality: number | null;
  avgProfessionalism: number | null;
  avgCleanliness: number | null;
}

function randomJitterDays(): number {
  return 3 + Math.floor(Math.random() * 5);
}

export async function loadVisibleReviewSnapshot(
  svc: Svc,
  userId: string,
  nowMs: number = Date.now(),
): Promise<ReviewDisplaySnapshot | null> {
  try {
    const { data } = await svc
      .from("review_display_batches")
      .select("avg_rating, review_count, good_rate, credit_display, visible_at, avg_punctuality, avg_professionalism, avg_cleanliness")
      .eq("user_id", userId)
      .lte("visible_at", new Date(nowMs).toISOString())
      .order("visible_at", { ascending: false })
      .limit(1);
    const row = ((data ?? []) as Array<Record<string, unknown>>)[0];
    if (!row) return null;
    return {
      avgRating: Number(row.avg_rating ?? 0),
      reviewCount: Number(row.review_count ?? 0),
      goodRate: row.good_rate == null ? null : Number(row.good_rate),
      creditDisplay: Number(row.credit_display ?? 0),
      visibleAt: String(row.visible_at),
      avgPunctuality: row.avg_punctuality == null ? null : Number(row.avg_punctuality),
      avgProfessionalism: row.avg_professionalism == null ? null : Number(row.avg_professionalism),
      avgCleanliness: row.avg_cleanliness == null ? null : Number(row.avg_cleanliness),
    };
  } catch {
    return null;
  }
}

/** 当前已可对外展示的批次 id 集合（墙面明细门）。 */
export async function loadVisibleBatchIds(svc: Svc, userId: string, nowMs: number = Date.now()): Promise<string[]> {
  try {
    const { data } = await svc
      .from("review_display_batches")
      .select("id, visible_at")
      .eq("user_id", userId)
      .lte("visible_at", new Date(nowMs).toISOString())
      .limit(200);
    return ((data ?? []) as Array<{ id: string }>).map((r) => String(r.id));
  } catch {
    return [];
  }
}

export async function generateDueReviewDisplayBatches(
  svc: Svc,
  now: Date = new Date(),
): Promise<{ generated: number; users: number }> {
  const nowMs = now.getTime();
  try {
    const { data: pending } = await svc
      .from("order_reviews")
      .select("id, reviewee_id, created_at")
      .eq("blind_state", "revealed")
      .is("display_batch_id", null)
      .is("hidden_at", null)
      .order("created_at", { ascending: true })
      .limit(1000);
    if (!pending || pending.length === 0) return { generated: 0, users: 0 };

    const byUser = new Map<string, Array<{ id: string; created_at: string }>>();
    for (const r of pending as Array<{ id: string; reviewee_id: string; created_at: string }>) {
      const list = byUser.get(r.reviewee_id) ?? [];
      list.push({ id: r.id, created_at: r.created_at });
      byUser.set(r.reviewee_id, list);
    }

    let generated = 0;
    for (const [userId, rows] of byUser) {
      const oldestMs = rows.length > 0 ? Date.parse(rows[0].created_at) : NaN;
      if (!isDisplayBatchDue(rows.length, Number.isFinite(oldestMs) ? oldestMs : null, nowMs)) continue;

      // 累计快照口径：全部已揭晓未隐藏评价（跨批次累计均分，与墙面总数一致）
      const { data: allRows } = await svc
        .from("order_reviews")
        .select("rating, passed_count, rating_punctuality, rating_professionalism, rating_cleanliness")
        .eq("reviewee_id", userId)
        .eq("blind_state", "revealed")
        .is("hidden_at", null);
      const all = (allRows ?? []) as Array<{
        rating: number | null;
        passed_count: number | null;
        rating_punctuality?: number | null;
        rating_professionalism?: number | null;
        rating_cleanliness?: number | null;
      }>;
      // 批18 三维均值（只认已填分项行；内部定档不读此列）
      const avgDim = (key: "rating_punctuality" | "rating_professionalism" | "rating_cleanliness") => {
        const nums = all.map((r) => r[key]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
        return nums.length > 0 ? Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 10) / 10 : null;
      };
      const avgPunctuality = avgDim("rating_punctuality");
      const avgProfessionalism = avgDim("rating_professionalism");
      const avgCleanliness = avgDim("rating_cleanliness");
      const ratings = all.map((r) => r.rating).filter((r): r is number => r != null);
      const avgRating = ratings.length > 0 ? Math.round((ratings.reduce((a, b) => a + b, 0) / ratings.length) * 10) / 10 : 0;
      const good = subjectiveGoodRate(all.map((r) => r.passed_count ?? 0));
      const { data: prof } = await svc.from("profiles").select("credit_score").eq("id", userId).maybeSingle();
      const creditDisplay = Number((prof as { credit_score?: number } | null)?.credit_score ?? 0);

      const batchId = crypto.randomUUID();
      const visibleAt = new Date(jitteredReleaseAt(nowMs, randomJitterDays())).toISOString();
      const { error: batchErr } = await svc.from("review_display_batches").insert({
        id: batchId,
        user_id: userId,
        avg_rating: avgRating,
        review_count: all.length,
        good_rate: good.rate,
        credit_display: creditDisplay,
        visible_at: visibleAt,
        avg_punctuality: avgPunctuality,
        avg_professionalism: avgProfessionalism,
        avg_cleanliness: avgCleanliness,
      });
      if (batchErr) {
        console.warn("[review-display] batch insert failed:", batchErr.message ?? batchErr);
        continue;
      }
      const { error: updErr } = await svc
        .from("order_reviews")
        .update({ display_batch_id: batchId })
        .in("id", rows.map((r) => r.id));
      if (updErr) {
        console.warn("[review-display] batch link failed:", updErr.message ?? updErr);
        continue;
      }
      generated += 1;
    }
    return { generated, users: byUser.size };
  } catch (e) {
    console.warn("[review-display] generation skipped:", e instanceof Error ? e.message : String(e));
    return { generated: 0, users: 0 };
  }
}

/** 月份桶文案（剥离具体日期）：2026年9月。 */
export function monthBucketLabel(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return `${d.getFullYear()}年${d.getMonth() + 1}月`;
}

/** 确定性伪随机乱序（同批次同顺序，跨批次由批量生成时刻自然错开）。 */
export function shuffleDeterministic<T>(items: T[], seedText: string): T[] {
  let h = 2166136261;
  for (let i = 0; i < seedText.length; i++) {
    h ^= seedText.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const rand = () => {
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    h ^= h >>> 13;
    return ((h >>> 0) % 100000) / 100000;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
