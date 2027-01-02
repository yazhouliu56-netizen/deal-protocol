/**
 * 混合语义波次重排纯核（双边智能匹配第 2 切片）：
 * 家庭固定/收藏/同性别四档硬优先级绝不越档，仅同档内以确定性三因子融合分排序；
 * 另给反“先发速度偏差”轻提示判定。纯函数零 IO、零随机，PII 不参与任何计算面。
 */
import { scoreSoftTraitFit, type SoftTraitFitProfile } from "./soft-profile";

/** 关系档位（数值越大优先级越高，与既有四档口径一致）：固定 3 > 收藏 2 > 同性别 1 > 普通 0。 */
export const WAVE_TIER = { normal: 0, sameGender: 1, favorite: 2, fixed: 3 } as const;

export interface HybridWaveCandidateInput {
  providerId: string;
  tier: number;
  distanceM?: number | null;
  /** matcher 原静态序归一化值 0–1（缺省由入参位置在档内推导，1 为最靠前）。 */
  originalRankNorm?: number | null;
  softProfile?: SoftTraitFitProfile | null;
  /** 0–1 响应可靠度；缺省/非法按新入驻中性 0.75 计，绝不误杀。 */
  responseReliability?: number | null;
}

export interface HybridWaveCandidateScored extends HybridWaveCandidateInput {
  hybridScore: number;
  softFitScore: number;
  reliabilityPct: number;
  softFitReasons: string[];
}

export interface HybridRerankWeights {
  original: number;
  softFit: number;
  reliability: number;
}

export const DEFAULT_HYBRID_WEIGHTS: HybridRerankWeights = { original: 0.45, softFit: 0.35, reliability: 0.2 };

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * 确定性档内三因子混合重排：tier 降序（硬序）→ hybridScore 降序 → distanceM 升序 → providerId 字典序。
 * 无软画像时 softFit 恒 50、可靠度恒 75，档内序回落到原静态序位置分，行为与原稳定排序等价。
 */
export function computeHybridWaveOrder(
  candidates: HybridWaveCandidateInput[],
  demandSignals: string[],
  weights: HybridRerankWeights = DEFAULT_HYBRID_WEIGHTS,
): HybridWaveCandidateScored[] {
  const list = (candidates ?? []).filter((c) => c && typeof c.providerId === "string" && c.providerId);
  // 档内位置归一化：同档候选按入参先后从 1 线性降至 0（单候选档恒 1）
  const tierTotals = new Map<number, number>();
  for (const c of list) tierTotals.set(c.tier, (tierTotals.get(c.tier) ?? 0) + 1);
  const tierSeen = new Map<number, number>();

  const scored: HybridWaveCandidateScored[] = list.map((c) => {
    const seen = tierSeen.get(c.tier) ?? 0;
    tierSeen.set(c.tier, seen + 1);
    const total = tierTotals.get(c.tier) ?? 1;
    const derivedNorm = total > 1 ? 1 - seen / (total - 1) : 1;
    const normRaw = typeof c.originalRankNorm === "number" && Number.isFinite(c.originalRankNorm) ? clamp(c.originalRankNorm, 0, 1) : derivedNorm;
    const fit = scoreSoftTraitFit(demandSignals ?? [], c.softProfile ?? {});
    const rel = typeof c.responseReliability === "number" && Number.isFinite(c.responseReliability) ? clamp(c.responseReliability, 0, 1) : 0.75;
    const reliabilityPct = round2(rel * 100);
    const hybridScore = round2(clamp(
      normRaw * 100 * weights.original + fit.score * weights.softFit + reliabilityPct * weights.reliability,
      0,
      100,
    ));
    return { ...c, hybridScore, softFitScore: fit.score, reliabilityPct, softFitReasons: fit.reasons };
  });

  return scored.sort((a, b) => {
    if (b.tier !== a.tier) return b.tier - a.tier;
    if (b.hybridScore !== a.hybridScore) return b.hybridScore - a.hybridScore;
    const da = typeof a.distanceM === "number" && Number.isFinite(a.distanceM) ? a.distanceM : Number.POSITIVE_INFINITY;
    const db = typeof b.distanceM === "number" && Number.isFinite(b.distanceM) ? b.distanceM : Number.POSITIVE_INFINITY;
    if (da !== db) return da - db;
    return a.providerId < b.providerId ? -1 : a.providerId > b.providerId ? 1 : 0;
  });
}

export interface FirstProposalBiasInput {
  /** 需求创建至今分钟数；未知传 null 时不提示。 */
  demandAgeMinutes?: number | null;
  quoteCount: number;
  isFixedProvider: boolean;
  softFitScore: number;
}

/**
 * 反“先发速度偏差”轻提示：仅当需求很新（<15 分钟）、仅 1 份报价、
 * 首位非固定熟人且软契合未达高优（<75）时善意提醒稍候对比；绝不阻断立刻锁单。
 */
export function evaluateFirstProposalBias(input: FirstProposalBiasInput): { shouldShowWaitHint: boolean; reasonText: string | null } {
  const age = typeof input.demandAgeMinutes === "number" && Number.isFinite(input.demandAgeMinutes) ? input.demandAgeMinutes : null;
  const shouldShow =
    age !== null && age >= 0 && age < 15 &&
    input.quoteCount === 1 &&
    !input.isFixedProvider &&
    !(typeof input.softFitScore === "number" && input.softFitScore >= 75);
  return shouldShow
    ? { shouldShowWaitHint: true, reasonText: "刚收到首份报价，如不着急也可稍候几分钟，小肥肥会继续为您对比更契合的服务者。" }
    : { shouldShowWaitHint: false, reasonText: null };
}
