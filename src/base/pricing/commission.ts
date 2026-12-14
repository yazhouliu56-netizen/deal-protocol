/**
 * 批11 三维动态抽佣纯函数（唯一真源）：
 * - 基础价值维度：功能刚需 11% / 情绪体验 16% / 混合 14%（模板 valueType 驱动，类目可经模板覆盖率替换）；
 * - 风险调节：R3/高敏高保障订单 +1.5% 保障管理权重；
 * - 高客单防跳单：超阈值（默认 ¥1000）部分费率梯级递减（默认 ×0.5），单笔平台抽佣封顶（默认 ¥300）。
 * 前置 0 额外结账收费：本函数只在成交里程碑/整单放款时切佣金，收银台合同价≡实付价不变。
 * 策略读数：平台配置 commissionPolicy（admin/config 可调）→ 本模块 DEFAULT 兜底；无策略键时
 * 调用方走历史扁平 commissionRate（未迁移环境零漂移）。
 */

export interface CommissionPolicy {
  functionalRate: number;
  experientialRate: number;
  hybridRate: number;
  highRiskUplift: number;
  highTicketThresholdYuan: number;
  highTicketExcessRateFactor: number;
  capYuanPerOrder: number;
}

export const DEFAULT_COMMISSION_POLICY: CommissionPolicy = {
  functionalRate: 0.11,
  experientialRate: 0.16,
  hybridRate: 0.14,
  highRiskUplift: 0.015,
  highTicketThresholdYuan: 1000,
  highTicketExcessRateFactor: 0.5,
  capYuanPerOrder: 300,
};

export type CommissionValueType = "functional" | "experiential" | "hybrid";

export interface CommissionBreakdown {
  amountYuan: number;
  commissionYuan: number;
  commissionCents: number;
  /** 有效费率 = 实际佣金 / 金额（封顶后低于名义费率，前端展示与净得试算用它对齐）。 */
  effectiveRate: number;
  baseRate: number;
  riskUplift: number;
  appliedRate: number;
  valueType: CommissionValueType;
  capped: boolean;
  overThresholdYuan: number;
}

const EXPERIENTIAL_HINTS = ["按摩", "推拿", "陪伴", "咨询", "组局", "陪诊陪护", "美甲", "美睫", "健身", "情感", "心理", "陪练"];
const HIGH_RISK_HINTS = ["高压", "电工", "医疗", "医生", "护士", "电梯", "燃气", "特种作业", "高空", "驾驶", "叉车", "焊工"];

/** 无模板时的价值类型关键词推断（确定性兜底，与模板口径同优先级：模板 > 关键词 > 功能型）。 */
export function inferValueTypeFromCategory(category: string | null | undefined): CommissionValueType {
  const t = String(category ?? "");
  if (!t) return "functional";
  if (EXPERIENTIAL_HINTS.some((k) => t.includes(k))) return "experiential";
  return "functional";
}

/** 高敏/强监管判定：riskTier=R3/high 或类目命中高敏词表。 */
export function isHighRiskForCommission(
  riskTier: string | null | undefined,
  category: string | null | undefined,
): boolean {
  const r = String(riskTier ?? "").toLowerCase();
  if (r === "r3" || r === "high") return true;
  const t = String(category ?? "");
  return HIGH_RISK_HINTS.some((k) => t.includes(k));
}

function clampRate(v: unknown, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(0.5, n));
}

/** 策略归一：逐字段钳制到安全域，非法回落默认档（admin 脏配置不击穿结算）。 */
export function normalizeCommissionPolicy(raw: Partial<CommissionPolicy> | null | undefined): CommissionPolicy {
  const d = DEFAULT_COMMISSION_POLICY;
  const num = (v: unknown, fb: number, lo: number, hi: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
  };
  return {
    functionalRate: clampRate(raw?.functionalRate, d.functionalRate),
    experientialRate: clampRate(raw?.experientialRate, d.experientialRate),
    hybridRate: clampRate(raw?.hybridRate, d.hybridRate),
    highRiskUplift: num(raw?.highRiskUplift, d.highRiskUplift, 0, 0.1),
    highTicketThresholdYuan: num(raw?.highTicketThresholdYuan, d.highTicketThresholdYuan, 0, 1_000_000),
    highTicketExcessRateFactor: num(raw?.highTicketExcessRateFactor, d.highTicketExcessRateFactor, 0, 1),
    capYuanPerOrder: num(raw?.capYuanPerOrder, d.capYuanPerOrder, 0, 1_000_000),
  };
}

export function computeCommission(
  amountYuan: number,
  opts: {
    valueType?: CommissionValueType | null;
    category?: string | null;
    riskTier?: string | null;
    policy?: Partial<CommissionPolicy> | null;
    /** 模板显式覆盖率（ammo_templates pricing_config.commissionRateOverride）：替换基础价值维度费率。 */
    overrideRate?: number | null;
  } = {},
): CommissionBreakdown {
  const policy = normalizeCommissionPolicy(opts.policy ?? DEFAULT_COMMISSION_POLICY);
  const amount = Number.isFinite(amountYuan) && amountYuan > 0 ? amountYuan : 0;
  const valueType: CommissionValueType =
    opts.valueType === "experiential" || opts.valueType === "hybrid" || opts.valueType === "functional"
      ? opts.valueType
      : inferValueTypeFromCategory(opts.category);
  const override = opts.overrideRate != null && Number.isFinite(Number(opts.overrideRate)) && Number(opts.overrideRate) >= 0 && Number(opts.overrideRate) <= 1
    ? Number(opts.overrideRate)
    : null;
  const baseRate = override ?? (valueType === "experiential" ? policy.experientialRate : valueType === "hybrid" ? policy.hybridRate : policy.functionalRate);
  const riskUplift = isHighRiskForCommission(opts.riskTier, opts.category) ? policy.highRiskUplift : 0;
  const appliedRate = Math.min(0.5, baseRate + riskUplift);

  const threshold = policy.highTicketThresholdYuan;
  const belowPart = Math.min(amount, threshold);
  const overPart = Math.max(0, amount - threshold);
  let commission = belowPart * appliedRate + overPart * appliedRate * policy.highTicketExcessRateFactor;
  let capped = false;
  if (policy.capYuanPerOrder > 0 && commission > policy.capYuanPerOrder) {
    commission = policy.capYuanPerOrder;
    capped = true;
  }
  const commissionCents = Math.round(commission * 100);
  const commissionYuan = commissionCents / 100;
  return {
    amountYuan: amount,
    commissionYuan,
    commissionCents,
    effectiveRate: amount > 0 ? commissionYuan / amount : 0,
    baseRate,
    riskUplift,
    appliedRate,
    valueType,
    capped,
    overThresholdYuan: overPart,
  };
}
