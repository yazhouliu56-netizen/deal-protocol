import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { logComplianceHit } from "@/lib/compliance/audit-log";
import {
  revealContractReviews,
  reviewRevealAt,
  starToPassedCount,
} from "@/lib/review/reveal";

/**
 * 模块7 合同互评统一接口（order_reviews 唯一权威源）：
 * - POST：当事方在 SETTLED 后各评一次；提交即 blind（14 天窗口），本人只看到"待揭晓"，
 *   对方在本方提交前完全看不见星级与评语；双方齐评（或到期）立即同时揭晓并应用信用。
 * - GET：先惰性揭晓，再回已揭晓评价（含被评方回复）；本人的盲态只回状态不回对方内容。
 * - POST reply 见同目录 reply 路由（揭晓后被评方限 1 次公开回复）。
 */

async function loadContractParty(svc: ReturnType<typeof getServiceClient>, contractId: string, userId: string) {
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, fund_status")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    id: string; customer_id?: string | null; provider_id?: string | null; fund_status?: string | null;
  } | null;
  if (!c) return { error: NextResponse.json({ error: "合同不存在" }, { status: 404 }) };
  const isCustomer = c.customer_id === userId;
  const isProvider = c.provider_id === userId;
  if (!isCustomer && !isProvider) {
    return { error: NextResponse.json({ error: "仅合同当事双方可评价" }, { status: 403 }) };
  }
  return { c, isCustomer, isProvider };
}

export const POST = withAuth(async (req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const body = (await req.json().catch(() => ({}))) as { rating?: unknown; comment?: unknown };
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return NextResponse.json({ error: "rating 须为 1–5 整数" }, { status: 400 });
  }
  const comment =
    typeof body.comment === "string" ? body.comment.slice(0, 500) : null;

  if (comment) {
    const comp = checkContentCompliance(comment, await loadComplianceContext());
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
  const loaded = await loadContractParty(svc, contractId, user.id);
  if (loaded.error) return loaded.error;
  const { c, isCustomer } = loaded;
  if (c.fund_status !== "SETTLED") {
    return NextResponse.json({ error: "合同结算后才可评价" }, { status: 409 });
  }
  const revieweeId = isCustomer ? c.provider_id : c.customer_id;
  if (!revieweeId) {
    return NextResponse.json({ error: "合同缺少对方信息" }, { status: 409 });
  }

  // 每人每合同限评一次（先查后插，防 NULL 唯一约束失效）
  const { data: dup } = await svc
    .from("order_reviews")
    .select("id, blind_state")
    .eq("contract_id", contractId)
    .eq("reviewer_id", user.id)
    .maybeSingle();
  if (dup) {
    return NextResponse.json({ error: "DUPLICATE_REVIEW", message: "您已评价过本合同" }, { status: 409 });
  }

  const { data: inserted, error: insertError } = await svc
    .from("order_reviews")
    .insert({
      contract_id: contractId,
      reviewer_id: user.id,
      reviewee_id: revieweeId,
      rating,
      comment,
      passed_count: starToPassedCount(rating),
      blind_state: "blind",
      reveal_at: reviewRevealAt(),
      credit_applied: false,
    })
    .select("id, blind_state")
    .single();
  if (insertError) {
    return NextResponse.json({ error: insertError.message }, { status: 500 });
  }

  // 双方齐评 → 立即同时揭晓并应用信用；到期同理（惰性）
  const rows = await revealContractReviews(svc, contractId);
  const mine = rows.find((r) => r.reviewer_id === user.id);
  return NextResponse.json({
    success: true,
    rating,
    revieweeId,
    revealed: mine?.blind_state === "revealed",
    reviewId: (inserted as { id?: string } | null)?.id ?? mine?.id ?? null,
  });
});

export const GET = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const loaded = await loadContractParty(svc, contractId, user.id);
  if (loaded.error) return loaded.error;

  // 读时惰性揭晓（双方齐评/到期）并同步应用信用
  const rows = await revealContractReviews(svc, contractId);
  const revealed = rows.filter((r) => r.blind_state === "revealed");
  const mine = rows.find((r) => r.reviewer_id === user.id);
  const myState = !mine ? "none" : mine.blind_state === "revealed" ? "revealed" : "blind";
  return NextResponse.json({
    reviews: revealed.map((r) => ({
      id: r.id,
      reviewer_id: r.reviewer_id,
      reviewee_id: r.reviewee_id,
      rating: r.rating,
      comment: r.comment,
      reviewee_reply: r.reviewee_reply ?? null,
      replied_at: r.replied_at ?? null,
      created_at: r.created_at,
    })),
    myState,
    myReviewId: mine?.id ?? null,
  });
});
