import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { logComplianceHit } from "@/lib/compliance/audit-log";

/**
 * POST /api/contracts/[id]/review（3B Task4 · 互评与信用闭环）
 * - 仅合同当事双方；合同须 SETTLED；每人每合同限评一次（唯一约束兜底 409）。
 * - 落库后按评分真实调整被评方 credit_score（5★+2 / 4★+1 / 3★0 / 2★-3 / 1★-5，钳制 0–100）。
 */
const CREDIT_DELTA: Record<number, number> = { 5: 2, 4: 1, 3: 0, 2: -3, 1: -5 };

export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const body = (await req.json().catch(() => ({}))) as { rating?: unknown; comment?: unknown };
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return NextResponse.json({ error: "rating 须为 1–5 整数" }, { status: 400 });
  }
  const comment =
    typeof body.comment === "string" ? body.comment.slice(0, 500) : null;

  // 12 批三级合规（评价文本全链覆盖）：🔴违法红线拦截不落库；🟠偏好放行 + 审计留痕。
  if (comment) {
    const comp = checkContentCompliance(comment);
    if (comp.tier !== "ok") {
      await logComplianceHit({ userId: user.id, source: "contracts.review", tier: comp.tier, reasons: comp.reasons, text: comment });
    }
    if (comp.tier === "hard") {
      return NextResponse.json(
        { error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons },
        { status: 400 },
      );
    }
  }

  const svc = getServiceClient();
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, fund_status")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    id: string; customer_id?: string | null; provider_id?: string | null; fund_status?: string | null;
  } | null;
  if (!c) return NextResponse.json({ error: "合同不存在" }, { status: 404 });

  const isCustomer = c.customer_id === user.id;
  const isProvider = c.provider_id === user.id;
  if (!isCustomer && !isProvider) {
    return NextResponse.json({ error: "仅合同当事双方可评价" }, { status: 403 });
  }
  if (c.fund_status !== "SETTLED") {
    return NextResponse.json({ error: "合同结算后才可评价" }, { status: 409 });
  }
  const revieweeId = isCustomer ? c.provider_id : c.customer_id;
  if (!revieweeId) {
    return NextResponse.json({ error: "合同缺少对方信息" }, { status: 409 });
  }

  const { error: insertError } = await svc.from("contract_reviews").insert({
    contract_id: contractId,
    reviewer_id: user.id,
    reviewee_id: revieweeId,
    rating,
    comment,
  });
  if (insertError) {
    if (String(insertError.code) === "23505" || insertError.message.includes("duplicate")) {
      return NextResponse.json({ error: "DUPLICATE_REVIEW", message: "您已评价过本合同" }, { status: 409 });
    }
    return NextResponse.json({ error: insertError.message }, { status: 500 });
  }

  let creditUpdated = false;
  let newCreditScore: number | null = null;
  try {
    const { data: prof } = await svc
      .from("profiles")
      .select("credit_score")
      .eq("id", revieweeId)
      .maybeSingle();
    const before = Number((prof as { credit_score?: number } | null)?.credit_score ?? 100);
    newCreditScore = Math.min(100, Math.max(0, before + (CREDIT_DELTA[rating] ?? 0)));
    const { error: updErr } = await svc
      .from("profiles")
      .update({ credit_score: newCreditScore })
      .eq("id", revieweeId);
    if (updErr) {
      console.error("[contracts/review] credit_score update failed:", updErr.message);
    } else {
      creditUpdated = true;
    }
  } catch (e) {
    console.error("[contracts/review] credit_score update threw:", e);
  }

  return NextResponse.json({
    success: true,
    rating,
    revieweeId,
    creditUpdated,
    newCreditScore,
  });
});
