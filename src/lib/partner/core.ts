/**
 * 批20 热插拔第三方合作组织纯口径（Partner plugin）：
 * - 组织自助创建（community_hub / service_team / online_creator / licensed_partner），
 *   能力勾选 promotion（获客推广）/ team_management（供给团队管理），与平台零绑定、随时进退；
 * - 团队长/队员内部分配上限 ≤15%（平台推荐参考 10%），电子签约留 agreed_at 时间戳；
 * - 培育期（默认 90 天或前 10 单，先到先止）内需求推广费 = 实收佣金 × 20%（可配）；
 * - 同组织自撮合防刷：同 org 互发互接 / 所有者与供需重合照常成交分润，但平台倒贴礼遇全屏蔽。
 */
export const PARTNER_ORG_TYPES = ["community_hub", "service_team", "online_creator", "licensed_partner", "other"] as const;
export type PartnerOrgType = (typeof PARTNER_ORG_TYPES)[number];

export const PARTNER_CAPABILITIES = ["promotion", "team_management"] as const;
export type PartnerCapability = (typeof PARTNER_CAPABILITIES)[number];

export const PARTNER_MAX_SPLIT_PCT = 15;
export const PARTNER_RECOMMENDED_SPLIT_PCT = 10;
export const PROMO_FEE_PCT_DEFAULT = 20;
export const CULTIVATION_DAYS_DEFAULT = 90;
export const CULTIVATION_MAX_ORDERS_DEFAULT = 10;

export function isPartnerOrgType(v: unknown): v is PartnerOrgType {
  return typeof v === "string" && (PARTNER_ORG_TYPES as readonly string[]).includes(v);
}

/** 能力勾选归一：仅白名单、去重；空选 → 空数组（建组织时由服务层要求至少一项）。 */
export function normalizeCapabilities(input: unknown): PartnerCapability[] {
  if (!Array.isArray(input)) return [];
  const out: PartnerCapability[] = [];
  for (const v of input) {
    if (typeof v === "string" && (PARTNER_CAPABILITIES as readonly string[]).includes(v) && !out.includes(v as PartnerCapability)) {
      out.push(v as PartnerCapability);
    }
  }
  return out;
}

/** 分配比例校验（电子签约入口）：有限数、0–15；越界即拒（防黑心中介上限的硬闸）。 */
export function validateSplitPct(pct: unknown): { ok: true; pct: number } | { ok: false; reason: string } {
  const n = Number(pct);
  if (!Number.isFinite(n)) return { ok: false, reason: "分配比例不合法" };
  const rounded = Math.round(n * 100) / 100;
  if (rounded < 0 || rounded > PARTNER_MAX_SPLIT_PCT) {
    return { ok: false, reason: `内部分配比例须在 0–${PARTNER_MAX_SPLIT_PCT}% 之间` };
  }
  return { ok: true, pct: rounded };
}

/** 服务方净得（平台佣金后）拆账：团队长分 = 净得 × agreed_split_pct%，队员留其余；分级取整守恒。 */
export function computeLeaderSplitCents(providerNetCents: number, agreedSplitPct: number): { leaderCents: number; memberCents: number } {
  const net = Math.max(0, Math.round(Number(providerNetCents) || 0));
  const pct = Math.min(PARTNER_MAX_SPLIT_PCT, Math.max(0, Number(agreedSplitPct) || 0));
  const leaderCents = Math.round((net * pct) / 100);
  return { leaderCents, memberCents: net - leaderCents };
}

/** 推广服务费：培育期内按实收佣金比例给推广组织（默认 20%）。 */
export function computePromoFeeCents(collectedCommissionCents: number, promoFeePct: number = PROMO_FEE_PCT_DEFAULT): number {
  const commission = Math.max(0, Math.round(Number(collectedCommissionCents) || 0));
  const pct = Math.min(100, Math.max(0, Number(promoFeePct) || 0));
  return Math.round((commission * pct) / 100);
}

export interface CultivationInput {
  orgCreatedAtMs: number;
  nowMs: number;
  /** 该组织此前已归因并结算的订单数（不含本单） */
  attributedOrderCount: number;
  cultivationDays?: number | null;
  cultivationMaxOrders?: number | null;
}

/** 培育期判定：90 天内且前 10 单内（任一边界先到即止）；任一上限配 0 = 该维度不设窗口。 */
export function isWithinCultivation(input: CultivationInput): boolean {
  const days = input.cultivationDays == null ? CULTIVATION_DAYS_DEFAULT : Math.max(0, Number(input.cultivationDays) || 0);
  const maxOrders = input.cultivationMaxOrders == null ? CULTIVATION_MAX_ORDERS_DEFAULT : Math.max(0, Number(input.cultivationMaxOrders) || 0);
  const daysOk = days <= 0 || input.nowMs - input.orgCreatedAtMs < days * 86400_000;
  const ordersOk = maxOrders <= 0 || input.attributedOrderCount < maxOrders;
  return daysOk && ordersOk;
}

export interface SelfMatchInput {
  demanderId: string;
  providerId: string;
  /** 需求侧推广归因组织（可空） */
  demandPartnerOrgId?: string | null;
  /** 服务方当前活跃所属组织（可空） */
  supplyPartnerOrgId?: string | null;
  /** 发单方活跃所属/自有组织集合（服务端解析：partner_members + owner 组织） */
  demanderOrgIds?: string[] | null;
}

/**
 * 自撮合防刷判定：命中则屏蔽一切平台倒贴型礼遇（免服务费券、推广服务费），
 * 但成交与组织内部分润照常（那是成员自己的钱）。
 * 命中条件：供需同人 / 服务方所属组织 == 需求推广组织 / 发单方是服务方组织成员（或组织主）。
 */
export function isSelfMatch(input: SelfMatchInput): boolean {
  if (input.demanderId && input.demanderId === input.providerId) return true;
  const supplyOrg = input.supplyPartnerOrgId ?? null;
  if (!supplyOrg) return false;
  if (input.demandPartnerOrgId && input.demandPartnerOrgId === supplyOrg) return true;
  if (input.demanderOrgIds?.includes(supplyOrg)) return true;
  return false;
}
