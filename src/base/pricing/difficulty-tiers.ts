/**
 * 四维难度/风险统一定价纯核（第3梯队 3-2 刀）：把 16 标准品类与长尾非标需求
 * 统一映射到 L1–L4 四档定价等级，驱动建议价的计费方式（时长套餐 / 按项锁价）
 * 与前端档位小标签。定档只依赖确定性规则：canonical 精确映射优先，
 * 未知需求按 complexity/effort/risk/customization 四维因子（0–5）综合评分。
 * 纯函数：零 IO、零框架依赖（仅同层 base 纯核互引）。
 */
import { resolveCanonicalCategory, type CanonicalCategoryId } from "../order/canonical-categories.ts";

export type PricingDifficultyTier = "L1" | "L2" | "L3" | "L4";
export type PricingBillingStyle = "duration_package" | "fixed_project";

/** 四维驱动因子（各维 0–5：0 无、5 最高）。 */
export interface DifficultyFactors {
  /** 复杂度：工序/协同/不确定性。 */
  complexity?: number;
  /** 体力难度：强度/耗时/搬运负荷。 */
  effort?: number;
  /** 风险责任：安全/资质/财产责任敞口。 */
  risk?: number;
  /** 定制程度：非标程度/反复沟通迭代。 */
  customization?: number;
}

export interface DifficultyTierMeta {
  tier: PricingDifficultyTier;
  label: string;
  billingStyle: PricingBillingStyle;
  description: string;
}

export const DIFFICULTY_TIER_META: Readonly<Record<PricingDifficultyTier, DifficultyTierMeta>> = {
  L1: { tier: "L1", label: "L1 轻享 · 透明参考", billingStyle: "duration_package", description: "纯陪伴聊天、日常跑腿等轻量服务，计时套餐透明参考" },
  L2: { tier: "L2", label: "L2 专注 · 标准套餐", billingStyle: "duration_package", description: "家政整理、就医陪诊、宠物上门等，按标准时长套餐锁定总价" },
  L3: { tier: "L3", label: "L3 技能 · 按项锁价", billingStyle: "fixed_project", description: "维修装机、适老改造、设计文稿等，按项一口价（材料款免抽）" },
  L4: { tier: "L4", label: "L4 定制 · 综合定档", billingStyle: "fixed_project", description: "多合一复合、大户型与长尾复杂定制，按四维因子综合评估" },
};

/** 16 标准品类 → 四档映射（与规格语义一项一档，canonical id 为键）。 */
export const CANONICAL_DIFFICULTY_TIERS: Readonly<Record<CanonicalCategoryId, PricingDifficultyTier>> = {
  companion: "L1",
  elder_companion: "L1",
  errand: "L1",
  housekeeping: "L2",
  home_organizing: "L2",
  care_companion: "L2",
  pet_care: "L2",
  massage: "L2",
  meetup: "L2",
  aging_retrofit: "L3",
  appliance_repair: "L3",
  pc_assembly: "L3",
  design_service: "L3",
  video_editing: "L3",
  copywriting: "L3",
  renovation: "L4",
};

const TIER_ORDER: Readonly<PricingDifficultyTier[]> = ["L1", "L2", "L3", "L4"];

export interface DifficultyTierInput {
  /** canonical 标准 id（精确命中优先）。 */
  canonicalCategoryId?: string | null;
  /** 类目文本（中文名/别名/自由文本），经 canonical 解析器归一。 */
  category?: string | null;
  /** 长尾未知需求的四维因子（任一维有值即启用动态定档）。 */
  factors?: DifficultyFactors | null;
  /** 模板真实风险档（R3/high 时动态定档至少 L3）。 */
  riskTier?: string | null;
}

export interface ResolvedDifficultyTier {
  tier: PricingDifficultyTier;
  tierLabel: string;
  billingStyle: PricingBillingStyle;
  canonicalCategoryId: string | null;
  /** 四维综合评分（0–5，仅因子定档时有值）。 */
  score: number | null;
  source: "canonical" | "factors" | "default";
}

function clampFactor(v: number | undefined): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(5, n)) : 2;
}

/** 四维综合评分：缺维按中性低值 2 计；R3/high 时风险维至少抬到 4。 */
export function scoreDifficultyFactors(factors: DifficultyFactors, riskTier?: string | null): number {
  const riskRaw = String(riskTier ?? "").toUpperCase();
  const highRisk = riskRaw === "R3" || riskRaw === "HIGH";
  const risk = highRisk ? Math.max(clampFactor(factors.risk), 4) : clampFactor(factors.risk);
  const sum = clampFactor(factors.complexity) + clampFactor(factors.effort) + risk + clampFactor(factors.customization);
  return Math.round((sum / 4) * 100) / 100;
}

/** 评分分档：<2 → L1，<3 → L2，<4 → L3，其余 L4。 */
export function tierFromScore(score: number): PricingDifficultyTier {
  if (score < 2) return "L1";
  if (score < 3) return "L2";
  if (score < 4) return "L3";
  return "L4";
}

function tierAtLeast(tier: PricingDifficultyTier, floor: PricingDifficultyTier): PricingDifficultyTier {
  return TIER_ORDER.indexOf(tier) >= TIER_ORDER.indexOf(floor) ? tier : floor;
}

function resolved(
  tier: PricingDifficultyTier,
  canonicalCategoryId: string | null,
  score: number | null,
  source: ResolvedDifficultyTier["source"],
): ResolvedDifficultyTier {
  const meta = DIFFICULTY_TIER_META[tier];
  return { tier, tierLabel: meta.label, billingStyle: meta.billingStyle, canonicalCategoryId, score, source };
}

/** 按 canonical id 直查档位（未知回 null，交动态/默认口径）。 */
export function difficultyTierForCanonical(id: string | null | undefined): PricingDifficultyTier | null {
  if (!id) return null;
  return CANONICAL_DIFFICULTY_TIERS[id as CanonicalCategoryId] ?? null;
}

/**
 * 统一定档入口（确定性）：
 * 1) canonical id 精确映射 → 2) 类目文本经 canonical 解析映射 →
 * 3) 长尾未知需求四维因子动态评分（R3/high 至少 L3）→ 4) 无证据回落 L2 标准套餐。
 */
export function resolvePricingDifficultyTier(input: DifficultyTierInput): ResolvedDifficultyTier {
  const direct = difficultyTierForCanonical(input.canonicalCategoryId);
  if (direct) return resolved(direct, input.canonicalCategoryId ?? null, null, "canonical");

  const byText = resolveCanonicalCategory(input.category);
  if (byText) {
    const tier = difficultyTierForCanonical(byText.id);
    if (tier) return resolved(tier, byText.id, null, "canonical");
  }

  const f = input.factors;
  const hasFactors = !!f && [f.complexity, f.effort, f.risk, f.customization].some((v) => typeof v === "number");
  const riskRaw = String(input.riskTier ?? "").toUpperCase();
  const highRisk = riskRaw === "R3" || riskRaw === "HIGH";
  if (hasFactors || highRisk) {
    const score = scoreDifficultyFactors(f ?? {}, input.riskTier);
    let tier = tierFromScore(score);
    if (highRisk) tier = tierAtLeast(tier, "L3");
    return resolved(tier, byText?.id ?? null, score, "factors");
  }

  return resolved("L2", null, null, "default");
}
