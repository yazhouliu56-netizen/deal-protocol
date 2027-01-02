import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getRouteClient } from "@/lib/supabase-route-client";
import { getServiceClient } from "@/lib/supabase-client";
// D-5 Phase E：协议定义资产归位 Base
import { getProtocol } from "@/base/order/protocol-definitions";
// R4-2 双轨评价：勾是真相、星是翻译（用户裁决 2026-09-16，翻译表锁定本文件）
import {
  effectiveSubjectivePass,
  subjectivePassedCount,
  type SubjectiveChecks,
} from "@/base/trust/subjective-check";
import {
  REVEAL_JITTER_MAX_DAYS,
  REVEAL_JITTER_MIN_DAYS,
  kGatePassed,
} from "@/base/trust/review-privacy";
import { decayLabel } from "@/base/trust/review";
import { subjectiveGoodRate } from "@/base/trust/bayesian-rating";
import { getObjectiveRates } from "@/lib/matching/objective-rate";
// 批15：明细墙只认已生效批次（乱序+月份桶），与公开名片同口径
import { loadVisibleBatchIds, monthBucketLabel, shuffleDeterministic } from "@/lib/review/display-batch";
// 第3B刀遗留入口加固：与现役互评同口径（合规 hard 拦截 + 公开评语掩码 + moderation 审计打标）
import { checkContentCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance";
import { loadComplianceContext } from "@/lib/compliance/context";
import { logComplianceHit } from "@/lib/compliance/audit-log";
import { autoFlag } from "@/base/risk/moderation";
import { maskEvidencePii } from "@/base/ai/evidence-normalize";
import { refreshProviderSoftProfileSafe } from "@/lib/matching/soft-profile-service";

/** 三勾→星翻译表（默认锁定：3→5 / 2→4 / 1→2 / 0→1，改一行即换）。 */
const CHECKS_TO_STARS = [1, 2, 4, 5] as const;

function isChecks(v: unknown): v is SubjectiveChecks {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.attitude === "boolean" &&
    typeof o.appearance === "boolean" &&
    typeof o.restoration === "boolean"
  );
}

export const POST = withAuth(async (req, user) => {
  const supabase = await getRouteClient();
  const body = await req.json();
  const { contractId, rating, comment, dimensionScores, checks, tags, hasAfterPhoto } = body;

  if (!contractId) {
    return NextResponse.json({ error: "缺少订单" }, { status: 400 });
  }

  // 第3B刀：公开评语先合规三级检（hard→400）+ moderation 审计打标（命中不新拦）+ 脱敏后落库；
  // 三勾翻译仍消费原文（effectiveSubjectivePass），掩码只作用于落库面。
  const commentText = typeof comment === "string" ? comment.slice(0, 500) : null;
  let moderationFlag: string | null = null;
  let maskedComment = commentText;
  if (commentText) {
    const comp = checkContentCompliance(commentText, await loadComplianceContext());
    if (comp.tier === "hard") {
      return NextResponse.json(
        { error: COMPLIANCE_MESSAGE, code: "COMPLIANCE_BLOCKED", tier: comp.tier, reasons: comp.reasons },
        { status: 400 },
      );
    }
    if (comp.tier !== "ok") {
      await logComplianceHit({ userId: user.id, source: "reviews.legacy", tier: comp.tier, reasons: comp.reasons, text: commentText });
    }
    moderationFlag = autoFlag(commentText);
    if (moderationFlag) {
      await logComplianceHit({ userId: user.id, source: "reviews.legacy.moderation", tier: "soft", reasons: [moderationFlag], text: commentText });
    }
    maskedComment = maskEvidencePii(commentText);
  }

  // 新轨三勾 / 老轨 1-5 星二选一（老客户端兼容）
  let effective: SubjectiveChecks | null = null;
  let stars: number | null = null;
  if (checks !== undefined) {
    if (!isChecks(checks)) {
      return NextResponse.json({ error: "三勾格式无效" }, { status: 400 });
    }
    effective = effectiveSubjectivePass({
      checks,
      hasAfterPhoto: hasAfterPhoto === true,
      tags,
      comment,
    });
    stars = CHECKS_TO_STARS[subjectivePassedCount(effective)];
  } else {
    if (!rating || rating < 1 || rating > 5) {
      return NextResponse.json({ error: "评分无效" }, { status: 400 });
    }
    stars = rating;
  }

  let contract: { protocol_id: string; provider_id: string; customer_id: string; fund_status: string } | null = null;
  try {
    const res = await supabase
      .from('contracts')
      .select('*')
      .eq('id', contractId)
      .single();
    contract = res.data as { protocol_id: string; provider_id: string; customer_id: string; fund_status: string };
    if (res.error || !contract) {
      return NextResponse.json({ error: "订单不存在" }, { status: 404 });
    }
    // 双盲：供需双方皆可交，被评方 = 对方
    if (contract.customer_id !== user.id && contract.provider_id !== user.id) {
      return NextResponse.json({ error: "无权评价" }, { status: 403 });
    }
    if (contract.fund_status !== "COMPLETED" && contract.fund_status !== "SATISFACTION_HELD" && contract.fund_status !== "SETTLED") {
      return NextResponse.json({ error: "订单未完成" }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: "查询订单失败" }, { status: 500 });
  }

  const revieweeId =
    contract.customer_id === user.id ? contract.provider_id : contract.customer_id;

  const reviewDef = getProtocol(contract.protocol_id)?.review;

  // 模块7 收敛：评价只写 order_reviews 唯一权威源（不再写 evidence_chain 老表）；
  // 查重只看 order_reviews（代码层先查，UNIQUE 遇 NULL 失效的兜底沿用）。
  try {
    const dup = await supabase
      .from('order_reviews')
      .select('id')
      .eq('contract_id', contractId)
      .eq('reviewer_id', user.id)
      .maybeSingle();
    if (dup.data) {
      return NextResponse.json({ error: "已评价过" }, { status: 400 });
    }
  } catch {
    /* 新表未迁移时跳过（老链路继续） */
  }

  // 统一落库：盲态 + 14 天揭晓窗口（双方齐评立即揭晓，见 lib/review/reveal）
  const { revealContractReviews, reviewRevealAt, starToPassedCount } = await import("@/lib/review/reveal");
  const jitterDays =
    REVEAL_JITTER_MIN_DAYS +
    Math.floor(Math.random() * (REVEAL_JITTER_MAX_DAYS - REVEAL_JITTER_MIN_DAYS + 1));
  let review: { id: string } | null = null;
  try {
    const res = await supabase.from('order_reviews').insert({
      contract_id: contractId,
      reviewer_id: user.id,
      reviewee_id: revieweeId,
      rating: stars,
      comment: maskedComment,
      checks: effective ?? null,
      tags: tags ?? null,
      has_after_photo: hasAfterPhoto === true,
      passed_count: effective ? subjectivePassedCount(effective) : starToPassedCount(stars ?? 3),
      blind_state: 'blind',
      reveal_at: reviewRevealAt(),
      jitter_days: jitterDays,
      credit_applied: false,
    }).select('id').single();
    review = res.data as { id: string } | null;
    if (res.error) throw res.error;
  } catch (e) {
    console.warn("order_reviews insert failed:", e);
    return NextResponse.json({ error: "评价提交失败" }, { status: 500 });
  }
  if (!review) {
    return NextResponse.json({ error: "评价提交失败" }, { status: 500 });
  }
  // 双方齐评/到期 → 立即揭晓并统一应用信用（与现役合同互评同一助手）
  const revealedRows = await revealContractReviews(supabase, contractId).catch(() => []);
  const mineRow = revealedRows.find((r) => r.reviewer_id === user.id);
  void refreshProviderSoftProfileSafe(revieweeId, contractId);
  void dimensionScores;
  void reviewDef;

  // 模块7：标签提取与信用老链已随三表合一退役——信用统一在揭晓时由 reveal 助手应用（上），
  // 不再走 evidence_chain + credit-engine 的旧双轨（防同一评价双计分）。
  return NextResponse.json(
    { review, blind: mineRow?.blind_state !== "revealed", revealed: mineRow?.blind_state === "revealed", ...(moderationFlag ? { moderationFlag } : {}) },
    { status: 201 },
  );
});

/**
 * GET /api/reviews?revieweeId=xxx
 * 服务者端只见双率（客观占位＋主观好评率），明细 k=5 门＋抖动到期才露，
 * 一律匿名（“某用户”＋模糊时间），永远不见 reviewer 身份。
 */
export const GET = withAuth(async (req, user) => {
  void user;
  const supabase = await getRouteClient();
  const { searchParams } = new URL(req.url);
  const revieweeId = searchParams.get("revieweeId");
  if (!revieweeId) {
    return NextResponse.json({ error: "缺少对象" }, { status: 400 });
  }
  const now = Date.now();
  const contractId = searchParams.get("contractId");
  // 双盲互见（双方都交即互见；超时揭晓由 cron 翻 blind_state，见 R4-3）
  let mutual = false;
  if (contractId) {
    try {
      const pair = await supabase
        .from('order_reviews')
        .select('reviewer_id')
        .eq('contract_id', contractId);
      const reviewers = new Set(((pair.data ?? []) as { reviewer_id: string }[]).map((r) => r.reviewer_id));
      mutual = reviewers.size >= 2;
    } catch {
      /* 互见未知，按不可见处理 */
    }
  }
  let rows: {
    passed_count: number | null;
    comment: string | null;
    tags: unknown;
    created_at: string;
    reveal_at: string | null;
  }[] = [];
  try {
    const res = await supabase
      .from('order_reviews')
      .select('passed_count, comment, tags, created_at, reveal_at')
      .eq('reviewee_id', revieweeId)
      .eq('blind_state', 'revealed');
    rows = (res.data ?? []) as typeof rows;
  } catch (e) {
    console.warn("order_reviews read skipped:", e);
  }
  const good = subjectiveGoodRate(
    rows.map((r) => r.passed_count ?? 0),
  );
  // R6 客观率（用户裁决 2026-09-18；R7 收敛至共享批量口径）：
  // 只给聚合（rate＋n），无明细；链路缺席回 null，不拦主观。
  // 注：contracts RLS 限当事方，匿名读恒空——必须走 service 派生（出境仅聚合，宪法 #8）。
  let objective: { rate: number | null; n: number } = { rate: null, n: 0 };
  try {
    objective = (await getObjectiveRates([revieweeId])).get(revieweeId) ?? objective;
  } catch (e) {
    console.warn("objective rate skipped:", e);
  }
  const nowMs = now;
  // 批15：有批次体系时明细仅已生效批次行（乱序+月份桶）；无批次存量回落旧 k 门路径
  let details: Array<{ alias: string; when: string; passedCount: number | null; comment: string | null; tags: unknown }> = [];
  try {
    const svc = getServiceClient();
    const visibleBatchIds = await loadVisibleBatchIds(svc, revieweeId, nowMs);
    const { data: anyBatch } = await svc
      .from("review_display_batches")
      .select("id")
      .eq("user_id", revieweeId)
      .limit(1);
    if ((anyBatch ?? []).length > 0) {
      const { data: batchRows } = visibleBatchIds.length > 0
        ? await svc
            .from("order_reviews")
            .select("passed_count, comment, tags, created_at")
            .eq("reviewee_id", revieweeId)
            .eq("blind_state", "revealed")
            .is("hidden_at", null)
            .in("display_batch_id", visibleBatchIds)
            .limit(50)
        : { data: [] };
      details = shuffleDeterministic((batchRows ?? []) as typeof rows, revieweeId)
        .slice(0, 10)
        .map((r) => ({
          alias: "某用户",
          when: monthBucketLabel(r.created_at),
          passedCount: r.passed_count,
          comment: r.comment,
          tags: r.tags,
        }));
    } else if (kGatePassed(rows.length)) {
      details = rows
        .filter((r) => r.reveal_at != null && nowMs >= Date.parse(r.reveal_at))
        .map((r) => ({
          alias: "某用户",
          when: decayLabel(Date.parse(r.created_at), nowMs),
          passedCount: r.passed_count,
          comment: r.comment,
          tags: r.tags,
        }));
    }
  } catch {
    details = [];
  }
  // 双盲互见判定：双方都交即互见；超时揭晓由 cron 翻 blind_state（R4-3）
  return NextResponse.json({
    subjectiveGoodRate: good.rate,
    n: good.n,
    objectiveGoodRate: objective.rate,
    objectiveN: objective.n,
    kGate: kGatePassed(rows.length),
    details,
    mutual,
  });
});
