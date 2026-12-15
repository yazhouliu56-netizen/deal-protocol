import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { adviseReviewAppeal } from "@/lib/review/appeal-advice";

/**
 * 批15 报复性差评申诉：被评方提交（仅限被评方本人），AI 给出初审建议（不裁决），
 * 管理员复核后经 decide 端点屏蔽/维持。重复待处理申诉 409。
 */
export const POST = withAuth(async (req, user, ...rest: unknown[]) => {
  const reviewId = (await (rest[0] as { params: Promise<{ id: string }> }).params).id;
  const body = (await req.json().catch(() => ({}))) as { reason?: unknown };
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
  if (!reason) return NextResponse.json({ error: "请填写申诉理由" }, { status: 400 });

  const comp = checkContentCompliance(reason, await loadComplianceContext());
  if (comp.tier === "hard") {
    return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });
  }

  const svc = getServiceClient();
  const { data: review } = await svc
    .from("order_reviews")
    .select("id, reviewee_id, hidden_at")
    .eq("id", reviewId)
    .maybeSingle();
  const r = review as { reviewee_id?: string; hidden_at?: string | null } | null;
  if (!r) return NextResponse.json({ error: "评价不存在" }, { status: 404 });
  if (r.reviewee_id !== user.id) {
    return NextResponse.json({ error: "仅被评方本人可申诉" }, { status: 403 });
  }
  if (r.hidden_at) return NextResponse.json({ error: "该评价已处理屏蔽" }, { status: 409 });

  const { data: dup } = await svc
    .from("review_appeals")
    .select("id")
    .eq("review_id", reviewId)
    .eq("appellant_id", user.id)
    .eq("status", "pending")
    .maybeSingle();
  if (dup) return NextResponse.json({ error: "已有待处理的申诉，请等待复核", code: "APPEAL_PENDING" }, { status: 409 });

  const advice = await adviseReviewAppeal(svc, { reviewId, appellantId: user.id, reason });
  const { data, error } = await svc
    .from("review_appeals")
    .insert({
      review_id: reviewId,
      appellant_id: user.id,
      reason,
      ai_advice: advice,
      status: "pending",
    })
    .select("id")
    .single();
  if (error) return NextResponse.json({ error: "申诉提交失败，请稍后重试" }, { status: 500 });
  return NextResponse.json({ appealId: (data as { id: string }).id, aiAdvice: advice }, { status: 201 });
});
