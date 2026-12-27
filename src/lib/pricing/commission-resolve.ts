import { getServiceClient } from "@/lib/supabase-client";
import { getConfig } from "@/lib/platform/config";
import {
  computeCommission,
  normalizeCommissionPolicy,
  type CommissionPolicy,
  type CommissionBreakdown,
} from "@/base/pricing/commission";
import { findTemplateConfigByText } from "@/lib/ammo/template-config";

/**
 * 批20 服务端抽佣解析器（试算/结算同源）：
 * - 平台配置存在 commissionPolicy → 四维低佣引擎（模板价值类型/场景 + 模板覆盖率先行；
 *   直签/搭子/材料实票/复约次数由调用方显式透传）；
 * - 无策略键（未迁移环境/单测桩）→ 历史扁平 commissionRate（零漂移回落）。
 * 合同创建时快照入 terms.commission，结算优先快照按比例分摊（单笔封顶只在整单口径成立）。
 */

export interface ResolvedCommission extends CommissionBreakdown {
  /** null = 历史扁平口径（effectiveRate 即扁平费率）。 */
  policy: CommissionPolicy | null;
}

export async function resolveCommissionPolicy(): Promise<CommissionPolicy | null> {
  try {
    const cfg = await getConfig();
    const raw = (cfg.fees as unknown as { commissionPolicy?: unknown })?.commissionPolicy;
    if (!raw || typeof raw !== "object") return null;
    return normalizeCommissionPolicy(raw as Partial<CommissionPolicy>);
  } catch {
    return null;
  }
}

export async function resolveLegacyCommissionRate(): Promise<number> {
  try {
    const cfg = await getConfig();
    const r = Number(cfg.fees.commissionRate ?? 0);
    return Number.isFinite(r) && r >= 0 && r <= 1 ? r : 0;
  } catch {
    return 0;
  }
}

export async function resolveCommissionForAmount(input: {
  amountYuan: number;
  category?: string | null;
  riskTier?: string | null;
  scene?: CommissionBreakdown["scene"] | null;
  isZeroCommissionBuddy?: boolean | null;
  isDirectContract?: boolean | null;
  extraMaterialYuan?: number | null;
  repeatCount?: number | null;
  highDisputeRisk?: boolean | null;
  svc?: ReturnType<typeof getServiceClient>;
}): Promise<ResolvedCommission> {
  const amountYuan = Number.isFinite(input.amountYuan) && input.amountYuan > 0 ? input.amountYuan : 0;
  const policy = await resolveCommissionPolicy();
  if (!policy) {
    const legacyRate = await resolveLegacyCommissionRate();
    const commissionCents = Math.round(Math.round(amountYuan * 100) * legacyRate);
    return {
      amountYuan,
      commissionableYuan: amountYuan,
      materialExcludedYuan: 0,
      commissionYuan: commissionCents / 100,
      commissionCents,
      effectiveRate: legacyRate,
      baseRate: legacyRate,
      riskUplift: 0,
      appliedRate: legacyRate,
      valueType: "functional",
      scene: "functional",
      directContract: false,
      repeatCapped: false,
      capped: false,
      overThresholdYuan: 0,
      policy: null,
    };
  }
  let valueType: CommissionBreakdown["valueType"] | undefined;
  let overrideRate: number | null = null;
  if (input.category) {
    try {
      const svc = input.svc ?? getServiceClient();
      const tpl = await findTemplateConfigByText(svc, input.category);
      if (tpl) {
        valueType = tpl.valueType;
        const ov = Number(tpl.pricingConfig?.commissionRateOverride);
        if (Number.isFinite(ov) && ov >= 0 && ov <= 1) overrideRate = ov;
      }
    } catch {
      /* 模板缺席走类目关键词推断 */
    }
  }
  const bd = computeCommission(amountYuan, {
    valueType,
    category: input.category,
    riskTier: input.riskTier,
    policy,
    overrideRate,
    scene: input.scene,
    isZeroCommissionBuddy: input.isZeroCommissionBuddy,
    isDirectContract: input.isDirectContract,
    extraMaterialYuan: input.extraMaterialYuan,
    repeatCount: input.repeatCount,
    highDisputeRisk: input.highDisputeRisk,
  });
  return { ...bd, policy };
}

interface TermsCommissionSnapshot {
  commissionYuan?: unknown;
}

function readSnapshotCents(termsRaw: unknown): number | null {
  let terms: Record<string, unknown> | null = null;
  if (typeof termsRaw === "string") {
    try { terms = JSON.parse(termsRaw) as Record<string, unknown>; } catch { return null; }
  } else if (termsRaw && typeof termsRaw === "object") {
    terms = termsRaw as Record<string, unknown>;
  }
  const comm = terms?.commission as TermsCommissionSnapshot | undefined;
  const y = Number(comm?.commissionYuan);
  return Number.isFinite(y) && y >= 0 ? Math.round(y * 100) : null;
}

/**
 * 合同级佣金分摊到基数（分期行/争议可分配额）：
 * 有建约快照 → 整单封顶佣金按比例分摊；无快照 → 对整单合同额现算动态佣金再按比例分摊
 * （阈值与封顶只在整单口径计算一次，逐期切片不重复触发）。
 */
export async function commissionCentsForContractBase(input: {
  contractAmountCents: number;
  baseAmountCents: number;
  contractTerms?: unknown;
  category?: string | null;
  riskTier?: string | null;
  scene?: CommissionBreakdown["scene"] | null;
  isZeroCommissionBuddy?: boolean | null;
  isDirectContract?: boolean | null;
  extraMaterialYuan?: number | null;
  repeatCount?: number | null;
  highDisputeRisk?: boolean | null;
  svc?: ReturnType<typeof getServiceClient>;
}): Promise<{ commissionCents: number; effectiveRate: number }> {
  const total = Math.max(0, Math.round(input.contractAmountCents));
  const base = Math.max(0, Math.round(input.baseAmountCents));
  if (total <= 0 || base <= 0) return { commissionCents: 0, effectiveRate: 0 };
  const snapshot = readSnapshotCents(input.contractTerms);
  if (snapshot != null) {
    const commissionCents = Math.round((snapshot * base) / total);
    return { commissionCents, effectiveRate: total > 0 ? commissionCents / base : 0 };
  }
  const bd = await resolveCommissionForAmount({
    amountYuan: total / 100,
    category: input.category,
    riskTier: input.riskTier,
    scene: input.scene,
    isZeroCommissionBuddy: input.isZeroCommissionBuddy,
    isDirectContract: input.isDirectContract,
    extraMaterialYuan: input.extraMaterialYuan,
    repeatCount: input.repeatCount,
    highDisputeRisk: input.highDisputeRisk,
    svc: input.svc,
  });
  const commissionCents = Math.round((bd.commissionCents * base) / total);
  return { commissionCents, effectiveRate: bd.effectiveRate };
}
