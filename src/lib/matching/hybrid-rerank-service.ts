import { extractDemandSoftSignals, type DemandSoftSignalInput } from "@/base/matching/soft-profile";
import { computeHybridWaveOrder, type HybridWaveCandidateScored } from "@/base/matching/hybrid-rerank";
import { loadProviderSoftProfilesMap } from "./soft-profile-service";

/**
 * 混合重排服务层（双边智能匹配第 2 切片）：从需求文案安全抽取软信号，批量读取软画像后交纯核档内重排。
 * 任意环节失败一律回落中性重排（等价原序），绝不阻塞派单发波；不输出任何 PII。
 */

export interface HybridWaveOrderRequest {
  candidates: Array<{ providerId: string; tier: number; distanceM?: number | null }>;
  context: {
    title?: unknown;
    description?: unknown;
    homeRules?: unknown;
    householdTaboos?: unknown;
  };
}

export async function buildHybridWaveOrder(
  req: HybridWaveOrderRequest,
): Promise<HybridWaveCandidateScored[]> {
  const candidates = req.candidates ?? [];
  let signals: string[] = [];
  try {
    signals = extractDemandSoftSignals(req.context as DemandSoftSignalInput);
  } catch {
    signals = [];
  }
  try {
    const profiles = await loadProviderSoftProfilesMap(candidates.map((c) => c.providerId));
    return computeHybridWaveOrder(
      candidates.map((c) => {
        const p = profiles.get(c.providerId);
        return {
          providerId: c.providerId,
          tier: c.tier,
          distanceM: c.distanceM ?? null,
          softProfile: p ? { softTags: p.soft_tags, traitScores: p.trait_scores } : null,
          responseReliability: p ? Number(p.response_reliability) : null,
        };
      }),
      signals,
    );
  } catch {
    // 画像读取失败优雅回落：中性契合 + 中性可靠度，档内等价原序
    return computeHybridWaveOrder(
      candidates.map((c) => ({ providerId: c.providerId, tier: c.tier, distanceM: c.distanceM ?? null })),
      signals,
    );
  }
}
