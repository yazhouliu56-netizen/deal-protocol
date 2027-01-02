import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { maskEvidencePii } from "@/base/ai/evidence-normalize";
import { autoFlag } from "@/base/risk/moderation";
import { loadComplianceContext } from "@/lib/compliance/context";
import { logComplianceHit } from "@/lib/compliance/audit-log";
import {
  revealContractReviews,
  reviewRevealAt,
  starToPassedCount,
} from "@/lib/review/reveal";
import { refreshProviderSoftProfileSafe } from "@/lib/matching/soft-profile-service";

/**
 * 模块7 合同互评统一接口（order_reviews 唯一权威源）：
 * - POST：当事方在 SETTLED 后各评一次；提交即 blind（14 天窗口），内部信用实时入账（matcher/贝叶斯不受影响）；
 * - GET（批15 信息迷雾）：绝不回传对方本单星级/评语/reviewer_id——只回本人回执（星级+状态）、
 *   对方是否已提交、本人评价是否已批次上墙、对方对本人评价的回复文本。单笔合同页零署名暴露；
 * - POST reply 见同目录 reply 路由（被评方在匿名墙回复，合同页仅同步展示回复文本）。
 */

/** 批18 三维分项清洗：1–5 整数，否则 null（不拦截主评；内部定档不读此列）。 */
function cleanDim(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}

async function loadContractParty(svc: ReturnType<typeof getServiceClient>, contractId: string, userId: string) {
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, fund_status, review_unlock_at")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    id: string; customer_id?: string | null; provider_id?: string | null; fund_status?: string | null; review_unlock_at?: string | null;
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
  const body = (await req.json().catch(() => ({}))) as {
    rating?: unknown;
    comment?: unknown;
    privateFeedback?: unknown;
    // 批18 三维分项（守时守约/专业技能/规范整洁）：缺省跟随主星由前端写入；非法值归 null 不拦截主评
    ratingPunctuality?: unknown;
    ratingProfessionalism?: unknown;
    ratingCleanliness?: unknown;
  };
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return NextResponse.json({ error: "rating 须为 1–5 整数" }, { status: 400 });
  }
  const comment =
    typeof body.comment === "string" ? body.comment.slice(0, 500) : null;

  // 批15 私密安全/体验反馈：仅平台风控可见，绝不对外展示（独立于公开评语）
  const privateFeedback =
    typeof body.privateFeedback === "string" && body.privateFeedback.trim()
      ? body.privateFeedback.trim().slice(0, 500)
      : null;
  if (privateFeedback) {
    const compP = checkContentCompliance(privateFeedback, await loadComplianceContext());
    if (compP.tier === "hard") {
      return NextResponse.json({ error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED" }, { status: 400 });
    }
  }
  // 第3B刀：公开评语脱敏后落库（手机号/证件/银行卡/邮箱掩码）；moderation 命中仅审计留痕不新拦
  // （中性提及如「提醒我妈吃保健品」不粗暴 400；硬拦仍只认既有合规三级 hard）
  let maskedComment = comment;
  let moderationFlag: string | null = null;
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
    moderationFlag = autoFlag(comment);
    if (moderationFlag) {
      await logComplianceHit({ userId: user.id, source: "contracts.review.moderation", tier: "soft", reasons: [moderationFlag], text: comment });
    }
    maskedComment = maskEvidencePii(comment);
  }

  const svc = getServiceClient();
  const loaded = await loadContractParty(svc, contractId, user.id);
  if (loaded.error) return loaded.error;
  const { c, isCustomer } = loaded;
  if (c.fund_status !== "SETTLED") {
    return NextResponse.json({ error: "合同结算后才可评价" }, { status: 409 });
  }
  // 批19A 延迟评价冷静期：未到解锁时刻服务端硬拦截（防当面强迫好评）；存量 null 不拦截
  const unlockAt = c.review_unlock_at ?? null;
  if (unlockAt && Date.parse(unlockAt) > Date.now()) {
    return NextResponse.json(
      {
        error: "REVIEW_COOLDOWN",
        code: "REVIEW_COOLDOWN",
        unlockAt,
        message: "为保障真实评价，结算后需冷静片刻再评价（系统将在解锁时刻开放评价按钮）",
      },
      { status: 409 },
    );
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
      comment: maskedComment,
      private_feedback: privateFeedback,
      passed_count: starToPassedCount(rating),
      // 批18 三维分项：1–5 整数校验后落库（内部定档不读此列，仅批次聚合展示）
      rating_punctuality: cleanDim(body.ratingPunctuality),
      rating_professionalism: cleanDim(body.ratingProfessionalism),
      rating_cleanliness: cleanDim(body.ratingCleanliness),
      blind_state: "blind",
      reveal_at: reviewRevealAt(),
      credit_applied: false,
    })
    .select("id, blind_state")
    .single();
  if (insertError) {
    return NextResponse.json({ error: insertError.message }, { status: 500 });
  }

  // 双方齐评 → 内部揭晓并应用信用（对外仍走批次墙）；到期同理（惰性）
  const rows = await revealContractReviews(svc, contractId);
  const mine = rows.find((r) => r.reviewer_id === user.id);
  void refreshProviderSoftProfileSafe(revieweeId, contractId);
  return NextResponse.json({
    success: true,
    rating,
    revieweeId,
    revealed: mine?.blind_state === "revealed",
    peerSubmitted: rows.some((r) => r.reviewer_id !== user.id),
    reviewId: (inserted as { id?: string } | null)?.id ?? mine?.id ?? null,
    ...(moderationFlag ? { moderationFlag } : {}),
  });
});

export const GET = withAuth(async (_req: Request, user, ...args: unknown[]) => {
  const { id: contractId } = await (args[0] as { params: Promise<{ id: string }> }).params;
  const svc = getServiceClient();
  const loaded = await loadContractParty(svc, contractId, user.id);
  if (loaded.error) return loaded.error;

  // 读时惰性揭晓（双方齐评/到期）并同步应用内部信用（批15：对外部分一律不回传对方内容）
  const rows = await revealContractReviews(svc, contractId);
  const mine = rows.find((r) => r.reviewer_id === user.id);
  const peer = rows.find((r) => r.reviewer_id !== user.id);
  const myState = !mine ? "none" : mine.blind_state === "revealed" ? "done" : "blind";
  // 本人评价是否已批次上墙（display_batch 已生效）
  let onWall = false;
  const mineBatchId = (mine as { display_batch_id?: string | null } | undefined)?.display_batch_id;
  if (mineBatchId) {
    const { data: batch } = await svc
      .from("review_display_batches")
      .select("visible_at")
      .eq("id", mineBatchId)
      .maybeSingle();
    const visibleAt = (batch as { visible_at?: string } | null)?.visible_at;
    onWall = !!visibleAt && Date.parse(visibleAt) <= Date.now();
  }
  const unlockAt = loaded.c.review_unlock_at ?? null;
  return NextResponse.json({
    myState,
    myRating: mine?.rating ?? null,
    peerSubmitted: !!peer,
    onWall,
    // 批19A 冷静期：前端凭此渲染挡箭牌提示卡（HH:mm 解锁文案），不下发任何对方评价内容
    reviewUnlockAt: unlockAt,
    reviewCooldown: !!unlockAt && Date.parse(unlockAt) > Date.now(),
    myReviewId: mine?.id ?? null,
    // 对方对本人评价的回复（无星级/身份关联信息，仅回复文本）
    peerReplyOnMine: mine?.reviewee_reply ?? null,
  });
});
