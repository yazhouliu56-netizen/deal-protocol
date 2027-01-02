import { getServiceClient } from "@/lib/supabase-client";
import { getObjectiveRates } from "@/lib/matching/objective-rate";
import { completeText } from "@/adapters/ai/gateway/engine";
import { checkTextsCompliance } from "@/base/safe/content-compliance";
import { maskEvidencePii } from "@/base/ai/evidence-normalize";
import {
  deriveProviderSoftProfile,
  type SoftProfileReviewInput,
  type SoftProfileWaveStatsInput,
} from "@/base/matching/soft-profile";
import { loadComplianceContext } from "@/lib/compliance/context";

/** 服务者软画像飞轮服务层：客观履约率+公开互评（显式列清单，绝不读私密反馈列）+安全简报+波次合法样本，经纯核派生 upsert；失败降级绝不回滚主交易。 */

type Svc = ReturnType<typeof getServiceClient>;

export interface ProviderSoftProfileRow {
  provider_id: string;
  soft_tags: string[];
  trait_scores: Record<string, number>;
  wave1_sent_count: number;
  wave1_matched_count: number;
  wave1_declined_count: number;
  response_reliability: number;
  ai_summary: string | null;
  last_source_contract_id: string | null;
  refreshed_at: string;
  updated_at: string;
}

const PROFILE_COLUMNS =
  "provider_id, soft_tags, trait_scores, wave1_sent_count, wave1_matched_count, wave1_declined_count, response_reliability, ai_summary, last_source_contract_id, refreshed_at, updated_at";

const COMPLETED_FUND_STATUSES = ["COMPLETED", "SATISFACTION_HELD", "SETTLED"];
/** 需求已明确进入结果态：已接单链路状态或终局状态（仍 OPEN/BOOKED/PENDING 不计入已送达样本）。 */
const DEMAND_DECIDED_STATUSES = ["ASSIGNED", "DEPARTED", "ARRIVED", "STARTED", "COMPLETED", "CANCELLED"];

function asIdArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v) as unknown;
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * 波次合法样本联合推导：provider 必须在 wave1_ids 中、对应 demands 行必须存在、
 * 且需求已进入明确结果态（接单锁定/终局/本人拒单任一成立）；接单以 demands.matched_provider_id == 本人计，
 * 同单既拒又接时接单优先（拒单不重复计罚）。B 单无波次行、落行失败回落样本天然不在统计内。
 */
async function loadWaveStats(svc: Svc, providerId: string): Promise<SoftProfileWaveStatsInput> {
  const empty: SoftProfileWaveStatsInput = { sentCount: 0, matchedCount: 0, declinedCount: 0 };
  try {
    let waveRows: Array<{ demand_id: string; wave1_ids: unknown; declined_ids: unknown }> = [];
    const contained = await svc.from("demand_dispatch_waves").select("demand_id, wave1_ids, declined_ids")
      .contains("wave1_ids", JSON.stringify([providerId])).order("created_at", { ascending: false }).limit(500);
    if (!contained.error) {
      waveRows = (contained.data ?? []) as typeof waveRows;
    } else {
      const fallback = await svc.from("demand_dispatch_waves").select("demand_id, wave1_ids, declined_ids")
        .order("created_at", { ascending: false }).limit(500);
      if (fallback.error) return empty;
      waveRows = ((fallback.data ?? []) as typeof waveRows).filter((r) => asIdArray(r.wave1_ids).includes(providerId));
    }
    waveRows = waveRows.filter((r) => asIdArray(r.wave1_ids).includes(providerId));
    if (waveRows.length === 0) return empty;

    const demandById = new Map<string, { status: string | null; matched_provider_id: string | null }>();
    const demandIds = [...new Set(waveRows.map((r) => r.demand_id).filter(Boolean))];
    for (let i = 0; i < demandIds.length; i += 200) {
      const chunk = demandIds.slice(i, i + 200);
      const { data, error } = await svc.from("demands").select("id, status, matched_provider_id").in("id", chunk);
      if (error) continue;
      for (const d of (data ?? []) as Array<{ id: string; status: string | null; matched_provider_id: string | null }>) {
        demandById.set(d.id, d);
      }
    }

    let sentCount = 0;
    let matchedCount = 0;
    let declinedCount = 0;
    for (const row of waveRows) {
      const demand = demandById.get(row.demand_id);
      if (!demand) continue;
      const declined = asIdArray(row.declined_ids).includes(providerId);
      const matchedToMe = demand.matched_provider_id === providerId;
      const decided = declined || matchedToMe || demand.matched_provider_id != null || DEMAND_DECIDED_STATUSES.includes(demand.status ?? "");
      if (!decided) continue;
      sentCount += 1;
      if (matchedToMe) matchedCount += 1;
      else if (declined) declinedCount += 1;
    }
    return { sentCount, matchedCount, declinedCount };
  } catch {
    return empty;
  }
}

/** 公开互评读取：显式列清单（绝不选取私密反馈列），仅已揭晓且未隐藏行。 */
async function loadPublicReviews(svc: Svc, providerId: string): Promise<SoftProfileReviewInput[]> {
  const cols =
    "rating, comment, tags, checks, passed_count, rating_punctuality, rating_professionalism, rating_cleanliness";
  try {
    const withHidden = await svc.from("order_reviews").select(cols).eq("reviewee_id", providerId)
      .eq("blind_state", "revealed").is("hidden_at", null).order("created_at", { ascending: false }).limit(50);
    if (!withHidden.error) return ((withHidden.data ?? []) as Array<Record<string, unknown>>).map(toReviewInput);
    const fallback = await svc.from("order_reviews").select(cols).eq("reviewee_id", providerId)
      .eq("blind_state", "revealed").order("created_at", { ascending: false }).limit(50);
    if (fallback.error) return [];
    return ((fallback.data ?? []) as Array<Record<string, unknown>>).map(toReviewInput);
  } catch {
    return [];
  }
}

function toReviewInput(r: Record<string, unknown>): SoftProfileReviewInput {
  return {
    rating: typeof r.rating === "number" ? r.rating : null,
    ratingPunctuality: typeof r.rating_punctuality === "number" ? r.rating_punctuality : null,
    ratingProfessionalism: typeof r.rating_professionalism === "number" ? r.rating_professionalism : null,
    ratingCleanliness: typeof r.rating_cleanliness === "number" ? r.rating_cleanliness : null,
    passedCount: typeof r.passed_count === "number" ? r.passed_count : null,
    tags: r.tags ?? null,
    checks: r.checks ?? null,
    comment: typeof r.comment === "string" ? r.comment : null,
  };
}

/** 安全简报摘要：仅已完工合同的 safety_briefing.summary_text（落库时已掩码），不取其它证据原文。 */
async function loadSafetySummaries(svc: Svc, providerId: string): Promise<string[]> {
  try {
    const { data: contracts, error } = await svc.from("contracts").select("id").eq("provider_id", providerId)
      .in("fund_status", COMPLETED_FUND_STATUSES).order("settled_at", { ascending: false }).limit(20);
    if (error) return [];
    const ids = new Set(((contracts ?? []) as Array<{ id: string }>).map((c) => c.id));
    if (ids.size === 0) return [];
    const { data: evidence, error: evErr } = await svc.from("evidence_log").select("payload, created_at")
      .eq("event_type", "safety_briefing").order("created_at", { ascending: false }).limit(100);
    if (evErr) return [];
    const out: string[] = [];
    for (const row of (evidence ?? []) as Array<{ payload: Record<string, unknown> | null }>) {
      const payload = row.payload ?? {};
      const cid = typeof payload.contract_id === "string" ? payload.contract_id : "";
      const text = typeof payload.summary_text === "string" ? payload.summary_text : "";
      if (ids.has(cid) && text.trim()) out.push(text);
      if (out.length >= 20) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function polishSummary(input: {
  deterministicSummary: string;
  softTags: string[];
  responseReliability: number;
  reviewCount: number;
}): Promise<string> {
  try {
    const outcome = await completeText({
      task: "classify",
      messages: [
        { role: "system", content: "你是服务者画像编辑。仅基于给定事实写一句自然中文摘要（40字以内），不得添加未给出的信息，不得出现联系方式、地址、姓名或任何数字编号。" },
        {
          role: "user",
          content: JSON.stringify({
            tags: input.softTags,
            responseReliability: input.responseReliability,
            reviewCount: input.reviewCount,
            deterministicSummary: input.deterministicSummary,
          }),
        },
      ],
      temperature: 0.3,
      maxTokens: 160,
      timeoutMs: 8000,
    });
    if (!outcome.ok) return input.deterministicSummary;
    const candidate = maskEvidencePii(outcome.content).replace(/\s+/g, " ").trim().slice(0, 140);
    if (candidate.length < 4) return input.deterministicSummary;
    const comp = checkTextsCompliance([candidate], { ...(await loadComplianceContext()), category: null });
    return comp.tier === "hard" ? input.deterministicSummary : candidate;
  } catch {
    return input.deterministicSummary;
  }
}

/** 刷新单个服务者软画像并 upsert 落库；上游数据缺席逐项降级为空集，落库失败抛错由调用方决定。 */
export async function refreshProviderSoftProfile(
  providerId: string,
  options: { sourceContractId?: string; allowLlmPolish?: boolean } = {},
): Promise<ProviderSoftProfileRow> {
  if (!providerId) throw new Error("providerId required");
  const svc = getServiceClient();
  const [objectiveMap, reviews, safetySummaries, waveStats] = await Promise.all([
    getObjectiveRates([providerId]).catch(() => new Map()),
    loadPublicReviews(svc, providerId),
    loadSafetySummaries(svc, providerId),
    loadWaveStats(svc, providerId),
  ]);
  const derived = deriveProviderSoftProfile({
    objectiveRate: objectiveMap.get(providerId) ?? null,
    reviews,
    safetySummaries,
    waveStats,
  });
  let aiSummary = derived.deterministicSummary;
  if (options.allowLlmPolish !== false && derived.reviewCount >= 2) {
    aiSummary = await polishSummary({
      deterministicSummary: derived.deterministicSummary,
      softTags: derived.softTags,
      responseReliability: derived.responseReliability,
      reviewCount: derived.reviewCount,
    });
  }
  const nowIso = new Date().toISOString();
  const row: ProviderSoftProfileRow = {
    provider_id: providerId,
    soft_tags: derived.softTags,
    trait_scores: derived.traitScores,
    wave1_sent_count: waveStats.sentCount,
    wave1_matched_count: waveStats.matchedCount,
    wave1_declined_count: waveStats.declinedCount,
    response_reliability: derived.responseReliability,
    ai_summary: aiSummary,
    last_source_contract_id: options.sourceContractId ?? null,
    refreshed_at: nowIso,
    updated_at: nowIso,
  };
  const { error } = await svc.from("provider_soft_profiles").upsert(row, { onConflict: "provider_id" });
  if (error) throw new Error(`provider_soft_profiles upsert failed: ${error.message}`);
  return row;
}

/** 非阻塞安全包裹：任何失败只留痕返回 false，绝不影响主交易链（结案/互评钩子专用）。 */
export async function refreshProviderSoftProfileSafe(providerId: string, sourceContractId?: string): Promise<boolean> {
  if (!providerId) return false;
  try {
    await refreshProviderSoftProfile(providerId, { sourceContractId });
    return true;
  } catch (e) {
    console.warn("[soft-profile] refresh skipped:", e instanceof Error ? e.message : String(e));
    return false;
  }
}

/** 批量按 ID 读取画像（匹配层与管家消费）；读取失败回空 Map 不阻断调用方。 */
export async function loadProviderSoftProfilesMap(providerIds: string[]): Promise<Map<string, ProviderSoftProfileRow>> {
  const out = new Map<string, ProviderSoftProfileRow>();
  const ids = [...new Set(providerIds)].filter(Boolean);
  if (ids.length === 0) return out;
  try {
    const svc = getServiceClient();
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const { data, error } = await svc.from("provider_soft_profiles").select(PROFILE_COLUMNS).in("provider_id", chunk);
      if (error) continue;
      for (const row of (data ?? []) as ProviderSoftProfileRow[]) out.set(row.provider_id, row);
    }
  } catch {
    return out;
  }
  return out;
}

/** 每日兜底批量刷新：过期画像优先 + 近期活跃服务者补位；逐个失败不中断整批（批内禁用 LLM 润色以 bound 巡检耗时）。 */
export async function batchRefreshProviderSoftProfiles(input: {
  limit?: number;
  staleHours?: number;
}): Promise<{ scanned: number; refreshed: number; failed: number }> {
  const limit = Math.max(1, Math.min(100, Math.floor(input.limit ?? 30) || 30));
  const staleHours = Math.max(1, Math.floor(input.staleHours ?? 24) || 24);
  const svc = getServiceClient();
  const cutoff = new Date(Date.now() - staleHours * 3600_000).toISOString();

  const staleIds: string[] = [];
  try {
    const { data } = await svc.from("provider_soft_profiles").select("provider_id").lt("refreshed_at", cutoff)
      .order("refreshed_at", { ascending: true }).limit(limit * 2);
    for (const r of (data ?? []) as Array<{ provider_id: string }>) staleIds.push(r.provider_id);
  } catch {
    /* 过期画像读取失败只影响排序优先级 */
  }

  const recentIds: string[] = [];
  try {
    const { data } = await svc.from("contracts").select("provider_id")
      .in("fund_status", COMPLETED_FUND_STATUSES).order("settled_at", { ascending: false }).limit(200);
    const seen = new Set<string>(staleIds);
    for (const r of (data ?? []) as Array<{ provider_id: string | null }>) {
      if (r.provider_id && !seen.has(r.provider_id)) {
        seen.add(r.provider_id);
        recentIds.push(r.provider_id);
      }
    }
  } catch {
    /* 近期活跃读取失败按仅过期画像刷新 */
  }

  const targets = [...staleIds, ...recentIds].slice(0, limit);
  let refreshed = 0;
  let failed = 0;
  for (const providerId of targets) {
    try {
      await refreshProviderSoftProfile(providerId, { allowLlmPolish: false });
      refreshed += 1;
    } catch {
      failed += 1;
    }
  }
  return { scanned: targets.length, refreshed, failed };
}
