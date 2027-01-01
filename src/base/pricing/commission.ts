/**
 * 批20 极简低佣四维引擎纯函数（唯一真源，老板签字共识见 docs/FINAL_CONSENSUS.md）：
 * - 场景基础费率：纯线上低风险 12% / 常规功能上门 13% / 高保障复杂·情绪照护 15% / 搭子 0%；
 * - 金额边际阶梯：¥0–500 场景率 → ¥500–2,000 边际 6.5%（高敏 R3 7%）→ ¥2,000+ 边际 3.5%（R3 4%）；
 *   常规封顶 ¥450，大型工程（≥¥20,000）封顶 ¥3,000；材料实票（extraMaterialYuan）不入佣金基数、0 抽佣；
 * - 熟客平滑：同双方复约第 2–3 单有效费率封顶 10%（R3 同线不低于其 10% 保底），第 4+ 单向 8% 靠拢（R3 10%），与会员保底同线绝不跌穿；高纠纷风险户不降；
 * - 自带关系直签通道（isDirectContract）：固定 6%（可配 3%~8%）、封顶 ¥250，禁叠加一切平台补贴；
 * - 会员减免保底线：经 applyCommissionFloor 钳制，最终实收有效费率不得跌破 8%（R3 10%），搭子/直签豁免；
 * - 内部三本账：实收服务费按 50% 平台底座 / 25% 供给侧绩效 / 25% 需求侧回馈拆分（直签 100% 归底座）。
 * 前置 0 额外结账收费：本函数只在成交里程碑/整单放款时切佣金，收银台合同价≡实付价不变。
 * 策略读数：平台配置 commissionPolicy（admin/config 可调）→ 本模块 DEFAULT 兜底；无策略键时
 * 调用方走历史扁平 commissionRate（未迁移环境零漂移）。旧批11 字段（highRiskUplift /
 * highTicket*）仅保留归一兼容、不再参与计算。
 */

export interface CommissionPolicy {
  /** 纯线上低风险基础费率（可配 6%~15%） */
  onlineRate: number;
  /** 常规功能上门基础费率（可配 8%~16%） */
  functionalRate: number;
  /** 高保障复杂 / 情绪照护基础费率（可配 10%~18%） */
  experientialRate: number;
  /** 混合型基础费率（可配 8%~16%，与功能上门档对齐） */
  hybridRate: number;
  /** ¥500–2,000 边际费率（6%~7%）；R3 同档 7% */
  midTierRate: number;
  midTierRateR3: number;
  /** ¥2,000+ 边际费率（3%~4%）；R3 留足风控保障 4% */
  largeTierRate: number;
  largeTierRateR3: number;
  tier1ThresholdYuan: number;
  tier2ThresholdYuan: number;
  /** 常规单笔封顶（¥450） */
  capYuanPerOrder: number;
  largeProjectThresholdYuan: number;
  largeProjectCapYuan: number;
  /** 复约第 2–3 单有效费率封顶（8%~12%，默认 10%） */
  repeatMidCapRate: number;
  /** 复约第 4+ 单保底靠拢费率（默认 8%；R3 10%，下限即会员保底线） */
  repeatFloorRate: number;
  repeatFloorRateR3: number;
  /** 自带直签托管费率（3%~8%）与低封顶 */
  directRate: number;
  directCapYuan: number;
  /** 内部三本账份额（对实收佣金，归一后和≡1） */
  ledgerBaseShare: number;
  ledgerSupplyShare: number;
  ledgerDemandShare: number;
  /** @deprecated 批11 遗留，仅归一兼容，不参与计算 */
  highRiskUplift?: number;
  /** @deprecated 批11 遗留，仅归一兼容，不参与计算 */
  highTicketThresholdYuan?: number;
  /** @deprecated 批11 遗留，仅归一兼容，不参与计算 */
  highTicketExcessRateFactor?: number;
}

export const DEFAULT_COMMISSION_POLICY: CommissionPolicy = {
  onlineRate: 0.12,
  functionalRate: 0.13,
  experientialRate: 0.15,
  hybridRate: 0.13,
  midTierRate: 0.065,
  midTierRateR3: 0.07,
  largeTierRate: 0.035,
  largeTierRateR3: 0.04,
  tier1ThresholdYuan: 500,
  tier2ThresholdYuan: 2000,
  capYuanPerOrder: 450,
  largeProjectThresholdYuan: 20000,
  largeProjectCapYuan: 3000,
  repeatMidCapRate: 0.1,
  repeatFloorRate: 0.08,
  repeatFloorRateR3: 0.1,
  directRate: 0.06,
  directCapYuan: 250,
  ledgerBaseShare: 0.5,
  ledgerSupplyShare: 0.25,
  ledgerDemandShare: 0.25,
  highRiskUplift: 0,
  highTicketThresholdYuan: 500,
  highTicketExcessRateFactor: 1,
};

/** 会员减免后实收保底线（直签/搭子豁免）。 */
export const COMMISSION_FLOOR_RATE = 0.08;
export const COMMISSION_FLOOR_RATE_R3 = 0.1;

export type CommissionValueType = "functional" | "experiential" | "hybrid";
export type CommissionScene = "online" | "functional" | "complex" | "buddy";

export interface CommissionBreakdown {
  amountYuan: number;
  /** 实际计佣基数（合同额 − 材料实票；材料 0 抽佣） */
  commissionableYuan: number;
  materialExcludedYuan: number;
  commissionYuan: number;
  commissionCents: number;
  /** 有效费率 = 实际佣金 / 计佣基数（封顶后低于名义费率，前端展示与净得试算用它对齐）。 */
  effectiveRate: number;
  baseRate: number;
  /** 高敏场景率与场景基础率之差（信息性，批20 不再做固定上调叠加） */
  riskUplift: number;
  /** 第一段实际应用费率（复约平滑/封顶前） */
  appliedRate: number;
  valueType: CommissionValueType;
  scene: CommissionScene;
  directContract: boolean;
  repeatCapped: boolean;
  capped: boolean;
  /** 高于第二档阈值（¥2,000）的计佣金额 */
  overThresholdYuan: number;
}

const EXPERIENTIAL_HINTS = ["按摩", "推拿", "陪伴", "咨询", "组局", "陪诊陪护", "美甲", "美睫", "健身", "情感", "心理", "陪练"];
const HIGH_RISK_HINTS = ["高压", "电工", "医疗", "医生", "护士", "电梯", "燃气", "特种作业", "高空", "驾驶", "叉车", "焊工"];
const ONLINE_HINTS = ["线上", "远程", "在线", "网络咨询"];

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

function isOnlineCategory(category: string | null | undefined): boolean {
  const t = String(category ?? "");
  return ONLINE_HINTS.some((k) => t.includes(k));
}

/** 策略归一：逐字段钳制到共识安全域，非法回落默认档（admin 脏配置不击穿结算）。 */
export function normalizeCommissionPolicy(raw: Partial<CommissionPolicy> | null | undefined): CommissionPolicy {
  const d = DEFAULT_COMMISSION_POLICY;
  const num = (v: unknown, fb: number, lo: number, hi: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
  };
  const tier1 = num(raw?.tier1ThresholdYuan, d.tier1ThresholdYuan, 0, 1_000_000);
  const tier2 = Math.max(tier1, num(raw?.tier2ThresholdYuan, d.tier2ThresholdYuan, 0, 1_000_000));
  const baseShare = num(raw?.ledgerBaseShare, d.ledgerBaseShare, 0, 1);
  const supplyShare = num(raw?.ledgerSupplyShare, d.ledgerSupplyShare, 0, 1);
  const demandShare = num(raw?.ledgerDemandShare, d.ledgerDemandShare, 0, 1);
  const shareSum = baseShare + supplyShare + demandShare;
  const shares = shareSum > 0
    ? { base: baseShare / shareSum, supply: supplyShare / shareSum, demand: demandShare / shareSum }
    : { base: d.ledgerBaseShare, supply: d.ledgerSupplyShare, demand: d.ledgerDemandShare };
  return {
    onlineRate: num(raw?.onlineRate, d.onlineRate, 0.06, 0.15),
    functionalRate: num(raw?.functionalRate, d.functionalRate, 0.08, 0.16),
    experientialRate: num(raw?.experientialRate, d.experientialRate, 0.1, 0.18),
    hybridRate: num(raw?.hybridRate, d.hybridRate, 0.08, 0.16),
    midTierRate: num(raw?.midTierRate, d.midTierRate, 0.06, 0.07),
    midTierRateR3: num(raw?.midTierRateR3, d.midTierRateR3, 0.06, 0.07),
    largeTierRate: num(raw?.largeTierRate, d.largeTierRate, 0.03, 0.04),
    largeTierRateR3: num(raw?.largeTierRateR3, d.largeTierRateR3, 0.03, 0.05),
    tier1ThresholdYuan: tier1,
    tier2ThresholdYuan: tier2,
    capYuanPerOrder: num(raw?.capYuanPerOrder, d.capYuanPerOrder, 0, 1_000_000),
    largeProjectThresholdYuan: num(raw?.largeProjectThresholdYuan, d.largeProjectThresholdYuan, 0, 10_000_000),
    largeProjectCapYuan: num(raw?.largeProjectCapYuan, d.largeProjectCapYuan, 0, 10_000_000),
    repeatMidCapRate: num(raw?.repeatMidCapRate, d.repeatMidCapRate, 0.08, 0.12),
    repeatFloorRate: num(raw?.repeatFloorRate, d.repeatFloorRate, 0.08, 0.1),
    repeatFloorRateR3: num(raw?.repeatFloorRateR3, d.repeatFloorRateR3, 0.1, 0.12),
    directRate: num(raw?.directRate, d.directRate, 0.03, 0.08),
    directCapYuan: num(raw?.directCapYuan, d.directCapYuan, 0, 1_000_000),
    ledgerBaseShare: shares.base,
    ledgerSupplyShare: shares.supply,
    ledgerDemandShare: shares.demand,
    highRiskUplift: num(raw?.highRiskUplift, 0, 0, 0.1),
    highTicketThresholdYuan: num(raw?.highTicketThresholdYuan, d.highTicketThresholdYuan ?? 500, 0, 1_000_000),
    highTicketExcessRateFactor: num(raw?.highTicketExcessRateFactor, d.highTicketExcessRateFactor ?? 1, 0, 1),
  };
}

export interface CommissionOptions {
  valueType?: CommissionValueType | null;
  category?: string | null;
  riskTier?: string | null;
  policy?: Partial<CommissionPolicy> | null;
  /** 模板显式覆盖率（ammo_templates pricing_config.commissionRateOverride）：替换第一段场景费率。 */
  overrideRate?: number | null;
  /** 显式场景（优先于关键词推断）；buddy 即 0 佣金 */
  scene?: CommissionScene | null;
  /** 搭子 0 佣金标记（demands/contracts.is_zero_commission_buddy 快照） */
  isZeroCommissionBuddy?: boolean | null;
  /** 自带关系直签托管通道 */
  isDirectContract?: boolean | null;
  /** 材料实票金额（不入计佣基数，0 抽佣） */
  extraMaterialYuan?: number | null;
  /** 同双方既往完成单数（熟客平滑入参；<2 不平滑） */
  repeatCount?: number | null;
  /** 高频违约/纠纷高风险户：命中则不享复约降佣 */
  highDisputeRisk?: boolean | null;
}

export function computeCommission(
  amountYuan: number,
  opts: CommissionOptions = {},
): CommissionBreakdown {
  const policy = normalizeCommissionPolicy(opts.policy ?? DEFAULT_COMMISSION_POLICY);
  const amount = Number.isFinite(amountYuan) && amountYuan > 0 ? amountYuan : 0;
  const material = Number.isFinite(Number(opts.extraMaterialYuan)) && Number(opts.extraMaterialYuan) > 0
    ? Math.min(amount, Number(opts.extraMaterialYuan))
    : 0;
  const commissionable = Math.max(0, amount - material);
  const valueType: CommissionValueType =
    opts.valueType === "experiential" || opts.valueType === "hybrid" || opts.valueType === "functional"
      ? opts.valueType
      : inferValueTypeFromCategory(opts.category);
  const highRisk = isHighRiskForCommission(opts.riskTier, opts.category);
  const directContract = opts.isDirectContract === true;
  const buddy = opts.scene === "buddy" || opts.isZeroCommissionBuddy === true;
  const scene: CommissionScene = opts.scene === "online" || opts.scene === "functional" || opts.scene === "complex" || opts.scene === "buddy"
    ? opts.scene
    : buddy
      ? "buddy"
      : valueType === "experiential"
        ? "complex"
        : isOnlineCategory(opts.category) && valueType === "functional"
          ? "online"
          : "functional";
  const override = opts.overrideRate != null && Number.isFinite(Number(opts.overrideRate)) && Number(opts.overrideRate) >= 0 && Number(opts.overrideRate) <= 1
    ? Number(opts.overrideRate)
    : null;
  const sceneBaseRate = scene === "online"
    ? policy.onlineRate
    : scene === "complex"
      ? policy.experientialRate
      : scene === "buddy"
        ? 0
        : valueType === "hybrid"
          ? policy.hybridRate
          : policy.functionalRate;
  const baseRate = override ?? sceneBaseRate;
  // 高敏第一段至少按高保障场景率（15%），不再做批11 式固定点位上调叠加；
  // 模板显式覆盖率优先原样生效（运营显式定价不被高敏保底改写）。
  const firstRate = buddy ? 0 : override != null ? baseRate : highRisk ? Math.max(baseRate, policy.experientialRate) : baseRate;
  const riskUplift = Math.round(Math.max(0, firstRate - baseRate) * 10000) / 10000;
  const midRate = highRisk ? policy.midTierRateR3 : policy.midTierRate;
  const largeRate = highRisk ? policy.largeTierRateR3 : policy.largeTierRate;

  const t1 = policy.tier1ThresholdYuan;
  const t2 = policy.tier2ThresholdYuan;
  const slice1Amt = Math.min(commissionable, t1);
  const slice2Amt = Math.max(0, Math.min(commissionable, t2) - t1);
  const slice3Amt = Math.max(0, commissionable - t2);

  let commission = 0;
  let repeatCapped = false;
  let capped = false;
  if (buddy || commissionable <= 0) {
    commission = 0;
  } else if (directContract) {
    commission = commissionable * policy.directRate;
    if (policy.directCapYuan > 0 && commission > policy.directCapYuan) {
      commission = policy.directCapYuan;
      capped = true;
    }
  } else {
    commission = slice1Amt * firstRate + slice2Amt * midRate + slice3Amt * largeRate;
    const repeat = Math.floor(Number(opts.repeatCount ?? 0) || 0);
    if (repeat >= 2 && opts.highDisputeRisk !== true) {
      // 复约封顶与会员保底同线（第3-2刀）：常规最低 8%、R3 最低 10%，高敏第 2–3 单亦不低于其保底
      const capRate = repeat >= 4
        ? (highRisk ? policy.repeatFloorRateR3 : policy.repeatFloorRate)
        : highRisk
          ? Math.max(policy.repeatMidCapRate, policy.repeatFloorRateR3)
          : policy.repeatMidCapRate;
      const cappedByRepeat = commissionable * capRate;
      if (commission > cappedByRepeat) {
        commission = cappedByRepeat;
        repeatCapped = true;
      }
    }
    const cap = commissionable >= policy.largeProjectThresholdYuan && policy.largeProjectThresholdYuan > 0
      ? policy.largeProjectCapYuan
      : policy.capYuanPerOrder;
    if (cap > 0 && commission > cap) {
      commission = cap;
      capped = true;
    }
  }

  const commissionCents = Math.round(commission * 100);
  const commissionYuan = commissionCents / 100;
  return {
    amountYuan: amount,
    commissionableYuan: commissionable,
    materialExcludedYuan: material,
    commissionYuan,
    commissionCents,
    effectiveRate: commissionable > 0 ? commissionYuan / commissionable : 0,
    baseRate,
    riskUplift,
    appliedRate: buddy ? 0 : directContract ? policy.directRate : firstRate,
    valueType,
    scene,
    directContract,
    repeatCapped,
    capped,
    overThresholdYuan: slice3Amt,
  };
}

export interface CommissionLedgerSplit {
  /** 平台底座账 */
  baseYuan: number;
  /** 供给侧服务质量绩效账本 */
  supplyYuan: number;
  /** 需求侧守信回馈账本 */
  demandYuan: number;
  totalYuan: number;
  baseShare: number;
  supplyShare: number;
  demandShare: number;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * 内部三本账拆分：对实收佣金按配置份额拆三账（默认 50%/25%/25%，尾差归底座账保和守恒）。
 * 直签通道 100% 归平台底座（禁补贴/绩效返佣连带隔离）；搭子单佣金为 0，三账恒 0。
 */
export function splitCommissionLedgers(
  commissionYuan: number,
  opts: { policy?: Partial<CommissionPolicy> | null; isDirectContract?: boolean | null } = {},
): CommissionLedgerSplit {
  const policy = normalizeCommissionPolicy(opts.policy ?? DEFAULT_COMMISSION_POLICY);
  const totalCents = Math.max(0, Math.round((Number(commissionYuan) || 0) * 100));
  if (opts.isDirectContract === true) {
    return {
      baseYuan: totalCents / 100,
      supplyYuan: 0,
      demandYuan: 0,
      totalYuan: totalCents / 100,
      baseShare: 1,
      supplyShare: 0,
      demandShare: 0,
    };
  }
  const supplyCents = Math.round(totalCents * policy.ledgerSupplyShare);
  const demandCents = Math.round(totalCents * policy.ledgerDemandShare);
  const baseCents = Math.max(0, totalCents - supplyCents - demandCents);
  return {
    baseYuan: baseCents / 100,
    supplyYuan: supplyCents / 100,
    demandYuan: demandCents / 100,
    totalYuan: totalCents / 100,
    baseShare: policy.ledgerBaseShare,
    supplyShare: policy.ledgerSupplyShare,
    demandShare: policy.ledgerDemandShare,
  };
}

export interface CommissionFloorResult {
  floorRate: number;
  floorYuan: number;
  /** 钳制后实际可享减免（不得击穿保底线） */
  appliedDiscountYuan: number;
  /** 减免后实收佣金 */
  payableCommissionYuan: number;
  floored: boolean;
}

/**
 * 保底费率硬钳制：会员减免（2.5% 等）叠加后，最终实收佣金不得低于
 * 计佣基数 × 8%（高敏 R3 10%）。本钳制只削减减免、不抬高佣金本身；
 * 计佣基数已低于保底线时减免全额拒绝（宁可少让利）。搭子单/直签通道豁免。
 * 入参 amountYuan 应为计佣基数（合同额 − 材料实票），与 computeCommission 同口径。
 */
export function applyCommissionFloor(input: {
  amountYuan: number;
  commissionYuan: number;
  discountYuan: number;
  isHighRisk?: boolean | null;
  isDirectContract?: boolean | null;
  isZeroCommissionBuddy?: boolean | null;
}): CommissionFloorResult {
  const amount = Math.max(0, Number(input.amountYuan) || 0);
  const commission = Math.max(0, Number(input.commissionYuan) || 0);
  const discount = Math.max(0, Number(input.discountYuan) || 0);
  if (input.isDirectContract === true || input.isZeroCommissionBuddy === true) {
    return {
      floorRate: 0,
      floorYuan: 0,
      appliedDiscountYuan: round2(discount),
      payableCommissionYuan: round2(Math.max(0, commission - discount)),
      floored: false,
    };
  }
  const floorRate = input.isHighRisk ? COMMISSION_FLOOR_RATE_R3 : COMMISSION_FLOOR_RATE;
  const floorYuan = round2(amount * floorRate);
  const payableBefore = round2(commission - discount);
  if (payableBefore >= floorYuan) {
    return { floorRate, floorYuan, appliedDiscountYuan: round2(discount), payableCommissionYuan: payableBefore, floored: false };
  }
  const applied = Math.max(0, round2(commission - floorYuan));
  return {
    floorRate,
    floorYuan,
    appliedDiscountYuan: applied,
    payableCommissionYuan: round2(commission - applied),
    floored: discount > applied,
  };
}
