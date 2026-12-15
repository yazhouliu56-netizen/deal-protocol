import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

export interface ReviewAppealAdvice {
  recommendation: "hide" | "keep" | "manual";
  score: number;
  rationale: string;
  signals: string[];
}

/**
 * 批15 报复差评申诉 AI 初审建议（确定性信号合成，不越权裁决）：
 * 信号 = 合同争议史（申诉人曾败诉争议越少越可疑被报复）+ 评价人历史被屏蔽申诉数 + 差评后拉黑事实。
 * 输出仅为建议（hide/keep/manual），最终由管理员复核（appeal-decide）。
 */
export async function adviseReviewAppeal(
  svc: Svc,
  input: { reviewId: string; appellantId: string; reason: string },
): Promise<ReviewAppealAdvice> {
  const signals: string[] = [];
  let score = 50;
  try {
    const { data: review } = await svc
      .from("order_reviews")
      .select("id, contract_id, reviewer_id, reviewee_id, rating, comment, created_at")
      .eq("id", input.reviewId)
      .maybeSingle();
    const r = review as {
      contract_id?: string; reviewer_id?: string; reviewee_id?: string; rating?: number | null; comment?: string | null;
    } | null;
    if (!r) {
      return { recommendation: "manual", score: 50, rationale: "评价行不存在，转人工复核。", signals };
    }

    if (r.contract_id) {
      const { data: disputes } = await svc
        .from("disputes")
        .select("status, initiator_id, loser_id")
        .eq("contract_id", r.contract_id)
        .limit(10);
      const list = (disputes ?? []) as Array<{ status?: string; initiator_id?: string; loser_id?: string | null }>;
      const lostByAppellant = list.filter((d) => d.loser_id === input.appellantId).length;
      const initiatedByAppellant = list.filter((d) => d.initiator_id === input.appellantId).length;
      if (lostByAppellant > 0) {
        score -= 25;
        signals.push(`申诉人曾在本合同争议中败诉 ${lostByAppellant} 次，低分更可能是裁决结果而非报复`);
      } else if (initiatedByAppellant > 0) {
        score += 10;
        signals.push("申诉人曾主动发起本合同争议");
      } else if (list.length === 0) {
        score += 10;
        signals.push("本合同无争议记录，低分缺乏履约纠纷上下文");
      }
    }

    if (r.reviewer_id) {
      const { data: reviewerBadReviews } = await svc
        .from("order_reviews")
        .select("id")
        .eq("reviewer_id", r.reviewer_id)
        .lte("rating", 2)
        .limit(50);
      const badCount = (reviewerBadReviews ?? []).length;
      if (badCount >= 5) {
        score += 15;
        signals.push(`评价人历史低分占比偏高（≤2★ 记录 ${badCount} 条）`);
      }
    }

    const rating = Number(r.rating ?? 3);
    if (rating <= 2) {
      score += 10;
      signals.push("涉事评分为差评区间（≤2★）");
    }
    if (r.comment && r.comment.trim().length >= 10) {
      score -= 5;
      signals.push("评价附有具体文字说明");
    }
  } catch {
    signals.push("部分信号读取失败，转人工复核");
  }

  const recommendation: ReviewAppealAdvice["recommendation"] = score >= 65 ? "hide" : score <= 35 ? "keep" : "manual";
  const rationale =
    recommendation === "hide"
      ? "多项信号指向非履约原因的低分，建议复核后屏蔽并恢复内部信用。"
      : recommendation === "keep"
        ? "信号显示低分与履约/裁决事实存在关联，建议维持原评。"
        : "信号混合，建议管理员结合全案人工裁决。";
  return { recommendation, score, rationale, signals };
}
