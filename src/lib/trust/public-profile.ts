import type { SupabaseClient } from "@supabase/supabase-js";
import { kGatePassed } from "@/base/trust/review-privacy";
import { decayLabel } from "@/base/trust/review";
import { subjectiveGoodRate } from "@/base/trust/bayesian-rating";
import { getObjectiveRates } from "@/lib/matching/objective-rate";
import { resolvePiiPlaintext } from "@/base/safe/pii-crypto";
import { ensurePiiKeyConfigured } from "@/lib/pii-key";
import {
  loadVisibleBatchIds,
  loadVisibleReviewSnapshot,
  monthBucketLabel,
  shuffleDeterministic,
} from "@/lib/review/display-batch";
import { cleanGearList, cleanPortfolioItems } from "@/lib/profile/portfolio";
import { evaluateBadgeTier, isColdStart } from "@/lib/trust/badge";
import { SOFT_TRAIT_LEXICON } from "@/base/matching/soft-profile";
import { cityBeatPercentile } from "@/lib/feedback/core";

/**
 * 批14 公开信任名片派生（自 trust-profile 路由原位抽出，接口与公开页共用同一白名单 DTO）：
 * 服务端 service_role 只读组装显式白名单字段；严禁返回 phone/email/证件/余额等 PII；
 * verification_real_name 仅服务端用于同名掩码判定，绝不下发；
 * 评价列表复用匿名规范：k≥5 门 + reveal_at 到期 + 「某用户」+ 模糊时间。
 */
type Svc = SupabaseClient;

export interface PublicTrustProfileDto {
  id: string;
  displayName: string;
  avatarPreset: string;
  bio: string | null;
  creditScore: number;
  memberDays: number;
  memberSince: string | null;
  verified: boolean;
  verifiedLabel: string;
  skillBadges: string[];
  completedAsProvider: number;
  completedAsCustomer: number;
  totalOrders: number;
  completionRate: number;
  avgRating: number;
  reviewCount: number;
  disputeLosses: number;
  subjectiveGoodRate: number | null;
  subjectiveN: number;
  objectiveGoodRate: number | null;
  details: Array<{
    id: string;
    contractId: string;
    revieweeId: string;
    alias: string;
    when: string;
    passedCount: number | null;
    comment: string | null;
    tags: unknown;
    rating: number | null;
    revieweeReply: string | null;
  }>;
  creditHighlights: Array<{ delta: number; reason: string | null; at: string | null }>;
  /** 批17B 质保履约统计：只认已定案单（完成 vs 认定违约），无记录 total=0 不展示。 */
  warranty: { fulfilled: number; breached: number; total: number; rate: number | null };
  /** 批18 自带装备清单（公开自填，最多10项）。 */
  gearList: string[];
  /** 批18 作品案例图（公开自填，最多6条；仅 url+一句话说明）。 */
  portfolioItems: Array<{ url: string; caption: string }>;
  /** 批18 分级徽章（只认已生效批次快照与公开信号，禁读内部信用分防侧漏；未实名回 null）。 */
  badge: { key: string; label: string } | null;
  /** 批18 冷启动信号区可见：无快照或快照评价数 <5 时为 true。 */
  coldStart: boolean;
  /** 批18 三维口碑（只认已生效批次快照均值，无数据显示 null）。 */
  reviewDims: { punctuality: number | null; professionalism: number | null; cleanliness: number | null };
  /** 批21 同城超越百分比：本人与同行只比已生效批次快照均值（无快照/样本不足为 null 不展示；绝不读实时内部评分）。 */
  cityBeatPct: number | null;
  /** 双边匹配第1切片 软特质徽章：仅公开非敏标签（词典白名单内，最多4枚；无画像空数组不展示）。 */
  softTags: string[];
}

const PUBLIC_PROFILE_COLUMNS =
  "id, name, credit_score, created_at, verification_status, skills_gate, verification_certificates, avatar_preset, bio, service_areas, dispute_losses, verification_real_name, gear_list, portfolio_items";

function maskDisplayName(name: string | null, realName: string | null, approved: boolean): string {
  const n = (name ?? "").trim() || "OTO 用户";
  if (approved && realName && n === realName.trim()) {
    return `${n.slice(0, 1)}**`;
  }
  return n;
}

function subjectiveGoodRateFn(rows: Array<{ passed_count: number | null }>) {
  return subjectiveGoodRate(rows.map((r) => r.passed_count ?? 0));
}

export async function loadPublicTrustProfile(svc: Svc, id: string): Promise<PublicTrustProfileDto | null> {
  const { data: profile, error } = await svc
    .from("profiles")
    .select(PUBLIC_PROFILE_COLUMNS)
    .eq("id", id)
    .maybeSingle();
  if (error || !profile) return null;
  const p = profile as {
    id: string;
    name: string | null;
    credit_score: number | null;
    created_at: string | null;
    verification_status: string | null;
    skills_gate: string | null;
    verification_certificates: unknown;
    avatar_preset: string | null;
    bio: string | null;
    service_areas: string | null;
    dispute_losses: number | null;
    verification_real_name: string | null;
    gear_list?: string[] | null;
    portfolio_items?: unknown;
  };

  const approved = p.verification_status === "approved";
  // 批11：真名密文落库——同名比对在服务端安全解码后进行（解码失败按无真名处理，绝不下发密文）。
  ensurePiiKeyConfigured();
  const displayName = maskDisplayName(p.name, resolvePiiPlaintext(p.verification_real_name), approved);

  // 高敏徽章：只认管理员通过标记（ADMIN_APPROVED:*），原始证书条目绝不回显。
  const certs = Array.isArray(p.verification_certificates) ? (p.verification_certificates as unknown[]) : [];
  const approvedCertCount = certs.filter(
    (c) => typeof c === "string" && c.startsWith("ADMIN_APPROVED:"),
  ).length;
  const skillBadges: string[] = [];
  if (p.skills_gate === "OPEN") skillBadges.push("高敏技能资质已通过平台审核");
  if (approvedCertCount > 0) skillBadges.push(`持证资质 ${approvedCertCount} 项已通过审核`);

  // 完成单数与完成率（service 派生，只出聚合）。
  const completedStatuses = ["COMPLETED", "SATISFACTION_HELD", "SETTLED"];
  const [{ count: providerCompleted }, { count: customerCompleted }, { data: providerContracts }, { data: customerContracts }] =
    await Promise.all([
      svc.from("contracts").select("*", { count: "exact", head: true }).eq("provider_id", id).in("fund_status", completedStatuses),
      svc.from("contracts").select("*", { count: "exact", head: true }).eq("customer_id", id).in("fund_status", completedStatuses),
      svc.from("contracts").select("id").eq("provider_id", id),
      svc.from("contracts").select("id").eq("customer_id", id),
    ]);
  const asProvider = providerContracts?.length ?? 0;
  const asCustomer = customerContracts?.length ?? 0;
  const totalOrders = asProvider + asCustomer;
  const completedTotal = (providerCompleted ?? 0) + (customerCompleted ?? 0);
  const completionRate = totalOrders > 0 ? Math.round((completedTotal / totalOrders) * 100) : 0;

  // 模块7 评分聚合统一读唯一权威源 order_reviews（已揭晓行）。
  let avgRating = 0;
  let reviewCount = 0;
  {
    const { data: rev } = await svc
      .from("order_reviews")
      .select("rating")
      .eq("reviewee_id", id)
      .eq("blind_state", "revealed");
    const ratings = ((rev ?? []) as Array<{ rating: number | null }>).map((r) => r.rating).filter((r): r is number => r != null);
    reviewCount = ratings.length;
    avgRating = reviewCount > 0 ? Math.round((ratings.reduce((a, b) => a + b, 0) / reviewCount) * 10) / 10 : 0;
  }

  // 批15 信息迷雾：对外聚合优先读已生效批次快照（无快照时过渡回落实时聚合，首批生成后永久接管）
  const displaySnap = await loadVisibleReviewSnapshot(svc, id);
  if (displaySnap) {
    avgRating = displaySnap.avgRating;
    reviewCount = displaySnap.reviewCount;
  }

  // 匿名评价墙（批15）：有批次体系时仅已生效批次行可上墙（乱序+月份桶）；无批次存量走旧 k 门路径
  let subjectiveGoodRate: number | null = null;
  let subjectiveN = 0;
  let objectiveGoodRate: number | null = null;
  const details: PublicTrustProfileDto["details"] = [];
  try {
    const visibleBatchIds = await loadVisibleBatchIds(svc, id);
    const { data: anyBatch } = await svc
      .from("review_display_batches")
      .select("id")
      .eq("user_id", id)
      .limit(1);
    const hasBatches = (anyBatch ?? []).length > 0;
    type WallRow = {
      id: string; contract_id?: string | null; passed_count: number | null; comment: string | null; tags: unknown; created_at: string; reveal_at?: string | null;
      reviewee_reply?: string | null; rating?: number | null;
    };
    let list: WallRow[] = [];
    if (hasBatches) {
      if (visibleBatchIds.length > 0) {
        const { data: rows } = await svc
          .from("order_reviews")
          .select("id, contract_id, passed_count, comment, tags, created_at, reviewee_reply, rating")
          .eq("reviewee_id", id)
          .eq("blind_state", "revealed")
          .is("hidden_at", null)
          .in("display_batch_id", visibleBatchIds)
          .order("created_at", { ascending: false })
          .limit(50);
        list = (rows ?? []) as WallRow[];
      }
    } else {
      const { data: rows } = await svc
        .from("order_reviews")
        .select("id, contract_id, passed_count, comment, tags, created_at, reveal_at, reviewee_reply, rating")
        .eq("reviewee_id", id)
        .eq("blind_state", "revealed")
        .order("created_at", { ascending: false })
        .limit(10);
      list = (rows ?? []) as WallRow[];
    }
    const good = subjectiveGoodRateFn(list);
    subjectiveGoodRate = displaySnap ? displaySnap.goodRate : good.rate;
    subjectiveN = displaySnap ? displaySnap.reviewCount : good.n;
    const nowMs = Date.now();
    if (hasBatches) {
      for (const r of shuffleDeterministic(list, id).slice(0, 10)) {
        details.push({
          id: r.id,
          contractId: r.contract_id ?? "",
          revieweeId: id,
          alias: "某用户",
          when: monthBucketLabel(r.created_at),
          passedCount: r.passed_count,
          comment: r.comment,
          tags: r.tags,
          rating: r.rating ?? null,
          revieweeReply: r.reviewee_reply ?? null,
        });
      }
    } else if (kGatePassed(list.length)) {
      for (const r of list) {
        if (r.reveal_at != null && nowMs >= Date.parse(r.reveal_at)) {
          details.push({
            id: r.id,
            contractId: r.contract_id ?? "",
            revieweeId: id,
            alias: "某用户",
            when: decayLabel(Date.parse(r.created_at), nowMs),
            passedCount: r.passed_count,
            comment: r.comment,
            tags: r.tags,
            rating: r.rating ?? null,
            revieweeReply: r.reviewee_reply ?? null,
          });
        }
      }
    }
    const objective = (await getObjectiveRates([id])).get(id);
    objectiveGoodRate = objective?.rate ?? null;
  } catch {
    /* 评价链路缺席只影响评价区，不阻断名片主体 */
  }

  // 近期信用正向摘要（只出增量与理由，不出他人任何信息）。
  const creditHighlights: PublicTrustProfileDto["creditHighlights"] = [];
  try {
    const { data: evts } = await svc
      .from("credit_events")
      .select("delta, reason, created_at")
      .eq("user_id", id)
      .order("created_at", { ascending: false })
      .limit(10);
    for (const e of (evts ?? []) as Array<{ delta: number | null; reason: string | null; created_at: string | null }>) {
      if (typeof e.delta === "number" && e.delta > 0) {
        creditHighlights.push({ delta: e.delta, reason: e.reason, at: e.created_at });
        if (creditHighlights.length >= 3) break;
      }
    }
  } catch {
    /* 明细链路缺席不阻断名片 */
  }

  // 批17B：质保履约率（已定案口径，与 computeWarrantyRate 单测同源；表缺席按零记录降级）
  let warranty = { fulfilled: 0, breached: 0, total: 0, rate: null as number | null };
  try {
    const { computeWarrantyRate } = await import("@/lib/warranty/core");
    const { data: wRows } = await svc
      .from("warranty_claims")
      .select("status")
      .eq("provider_id", p.id)
      .in("status", ["completed", "rejected_unjustified", "expired_no_response"])
      .limit(500);
    warranty = computeWarrantyRate(((wRows ?? []) as Array<{ status: string }>).map((r) => r.status));
  } catch {
    /* 质保表缺席（旧环境）按无记录降级，不虚标 */
  }

  // 批18：装备/作品（公开自填，结构清洗后出境）+ 分级徽章（防侧漏：只认快照聚合）+ 三维口碑 + 冷启动信号
  const gearList = cleanGearList(p.gear_list ?? []);
  const portfolioItems = cleanPortfolioItems(p.portfolio_items);
  const badge = evaluateBadgeTier({
    verified: approved,
    certApproved: skillBadges.length > 0,
    snapshotReviewCount: displaySnap?.reviewCount ?? null,
    snapshotAvg: displaySnap?.avgRating ?? null,
    completedAsProvider: providerCompleted ?? 0,
    completionRate,
  });
  const coldStart = isColdStart(displaySnap?.reviewCount ?? null);
  const reviewDims = {
    punctuality: displaySnap?.avgPunctuality ?? null,
    professionalism: displaySnap?.avgProfessionalism ?? null,
    cleanliness: displaySnap?.avgCleanliness ?? null,
  };

  // 批21 同城超越百分比：严格仅读已生效批次快照（本人须有快照，同行取各自最新已生效快照均值）
  let cityBeatPct: number | null = null;
  if (displaySnap && displaySnap.avgRating > 0) {
    try {
      const { data: peerRows } = await svc
        .from("review_display_batches")
        .select("user_id, avg_rating, visible_at")
        .lte("visible_at", new Date().toISOString())
        .order("visible_at", { ascending: false })
        .limit(400);
      const seen = new Set<string>([id]);
      const peers: number[] = [];
      for (const r of (peerRows ?? []) as Array<{ user_id?: string; avg_rating?: number | null }>) {
        const uid = String(r.user_id ?? "");
        if (!uid || seen.has(uid)) continue;
        seen.add(uid);
        const avg = Number(r.avg_rating ?? 0);
        if (avg > 0) peers.push(avg);
      }
      cityBeatPct = cityBeatPercentile(displaySnap.avgRating, peers);
    } catch {
      cityBeatPct = null;
    }
  }

  // 双边匹配第1切片：软画像标签仅透出词典白名单内的公开标签（库内异常值不外溢），缺席降级空数组
  let softTags: string[] = [];
  try {
    const { data: sp } = await svc.from("provider_soft_profiles").select("soft_tags").eq("provider_id", id).maybeSingle();
    const labels = new Set(SOFT_TRAIT_LEXICON.map((t) => t.label));
    const raw = (sp as { soft_tags?: unknown } | null)?.soft_tags;
    if (Array.isArray(raw)) softTags = raw.filter((t): t is string => typeof t === "string" && labels.has(t)).slice(0, 4);
  } catch {
    softTags = [];
  }

  const createdMs = p.created_at ? Date.parse(p.created_at) : NaN;
  const memberDays = Number.isFinite(createdMs) ? Math.max(0, Math.floor((Date.now() - createdMs) / 86_400_000)) : 0;

  return {
    id: p.id,
    displayName,
    avatarPreset: p.avatar_preset ?? "mint",
    bio: p.bio ? String(p.bio).slice(0, 200) : null,
    // 批15：对外信用分只认已生效批次快照（内部真值 credit_score 仅供匹配/风控）
    creditScore: displaySnap ? displaySnap.creditDisplay : (p.credit_score ?? 0),
    memberDays,
    memberSince: p.created_at,
    verified: approved,
    verifiedLabel: approved ? "实名已核验（平台全要素核验通过）" : "未完成实名核验",
    skillBadges,
    completedAsProvider: providerCompleted ?? 0,
    completedAsCustomer: customerCompleted ?? 0,
    totalOrders,
    completionRate,
    avgRating: Math.round(avgRating * 10) / 10,
    reviewCount,
    disputeLosses: p.dispute_losses ?? 0,
    subjectiveGoodRate,
    subjectiveN,
    objectiveGoodRate,
    details,
    creditHighlights,
    warranty,
    gearList,
    portfolioItems,
    badge,
    coldStart,
    reviewDims,
    cityBeatPct,
    softTags,
  };
}
