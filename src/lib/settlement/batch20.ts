import type { SupabaseClient } from "@supabase/supabase-js";
import { applyCommissionFloor, isHighRiskForCommission, splitCommissionLedgers } from "@/base/pricing/commission";
import {
  applyFeeWaiverPct,
  computeCommissionDiscount,
  isAbuseCircuitTripped,
} from "@/lib/membership/core";
import {
  accrueCommissionSavedOnce,
  consumeFeeWaiverVoucher,
  detectAbuseSignals,
  ensureMonthlyFeeWaiverVoucher,
  loadEffectiveMembership,
} from "@/lib/membership/service";
import {
  computeLeaderSplitCents,
  computePromoFeeCents,
  isSelfMatch,
  isWithinCultivation,
} from "@/lib/partner/core";
import {
  getActivePartnerMember,
  loadOrganization,
  resolveOrgIdForProvider,
  resolveOrgIdsForUser,
} from "@/lib/partner/service";
import { resolveCommissionPolicy } from "@/lib/pricing/commission-resolve";
import { creditWalletAtomic, debitWalletAtomic } from "@/lib/wallet/wallet-atomic";

type Svc = SupabaseClient;

/**
 * 批20 结算统一接线（三落点同源：milestone rows / satisfaction / proposal-settle）：
 * - 会员减免经 applyCommissionFloor 保底钳制（实收不破 8%/R3 10%，直签与搭子豁免且禁减免）；
 * - 比例免服务费券在保底之后消费（绝不扣师傅基础工钱，只冲平台佣金；直签/自撮合屏蔽）；
 * - 结算后落三本账（commission_ledger_entries）、供给团队内部分润拆账（partner_split）、
 *   培育期需求推广费。全部后置记账 best-effort：失败只告警，绝不回滚已入账主结算。
 */

export interface ContractBatch20Fields {
  accountGroupId: string | null;
  isDirectContract: boolean;
  demandPartnerOrgId: string | null;
  supplyPartnerOrgId: string | null;
  isZeroCommissionBuddy: boolean;
  /** 批20 D：收银台未勾选免服务费券 → terms.feeWaiverOptOut（结算跳过券消费，会员 2.5% 减免不受影响）。 */
  feeWaiverOptOut: boolean;
  /** 第2-2A刀：定向单（target_provider_id 非空）或复约建单（rebook 来源）→ 禁叠平台补贴券（会员付费减免不受影响）。 */
  isTargetedOrRepeat: boolean;
}

function parseTerms(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

/** 读取合同批20列（独立查询，老库缺列回落 terms 快照标志，零阻断）。 */
export async function loadContractBatch20Fields(svc: Svc, contractId: string, termsRaw?: unknown): Promise<ContractBatch20Fields> {
  const terms = parseTerms(termsRaw);
  const comm = (terms.commission && typeof terms.commission === "object" ? (terms.commission as Record<string, unknown>) : {}) as Record<string, unknown>;
  const fallback: ContractBatch20Fields = {
    accountGroupId: typeof terms.accountGroupId === "string" ? terms.accountGroupId : null,
    isDirectContract: comm.isDirectContract === true || comm.directContract === true,
    demandPartnerOrgId: typeof terms.demandPartnerOrgId === "string" ? terms.demandPartnerOrgId : null,
    supplyPartnerOrgId: typeof terms.supplyPartnerOrgId === "string" ? terms.supplyPartnerOrgId : null,
    isZeroCommissionBuddy: terms.isZeroCommissionBuddy === true,
    feeWaiverOptOut: terms.feeWaiverOptOut === true,
    isTargetedOrRepeat:
      (typeof terms.targetProviderId === "string" && terms.targetProviderId !== "") ||
      (typeof terms.rebookFromContractId === "string" && terms.rebookFromContractId !== ""),
  };
  try {
    const { data, error } = await svc
      .from("contracts")
      .select("account_group_id, is_direct_contract, demand_partner_org_id, supply_partner_org_id, is_zero_commission_buddy, demand_id")
      .eq("id", contractId)
      .maybeSingle();
    if (error || !data) return fallback;
    const row = data as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" && v ? v : null);
    // 第2-2A刀：定向/复约口径以需求行为准（target_provider_id 非空或 rebook 建单来源）。
    let targetedOrRepeat = fallback.isTargetedOrRepeat;
    const demandId = str(row.demand_id);
    if (demandId) {
      try {
        const { data: dRow } = await svc
          .from("demands")
          .select("target_provider_id, rebook_from_contract_id")
          .eq("id", demandId)
          .maybeSingle();
        const d = dRow as { target_provider_id?: string | null; rebook_from_contract_id?: string | null } | null;
        if (d?.target_provider_id || d?.rebook_from_contract_id) targetedOrRepeat = true;
      } catch { /* 需求行缺席按 terms 回落口径 */ }
    }
    return {
      accountGroupId: str(row.account_group_id) ?? fallback.accountGroupId,
      isDirectContract: row.is_direct_contract === true || fallback.isDirectContract,
      demandPartnerOrgId: str(row.demand_partner_org_id) ?? fallback.demandPartnerOrgId,
      supplyPartnerOrgId: str(row.supply_partner_org_id) ?? fallback.supplyPartnerOrgId,
      isZeroCommissionBuddy: row.is_zero_commission_buddy === true || fallback.isZeroCommissionBuddy,
      feeWaiverOptOut: fallback.feeWaiverOptOut,
      isTargetedOrRepeat: targetedOrRepeat,
    };
  } catch {
    return fallback;
  }
}

/** 家庭成员集合（豁免卡候选持卡人解析：本人 + 同组全员）。 */
export async function resolveHouseholdMemberIds(svc: Svc, accountGroupId: string | null | undefined): Promise<string[]> {
  if (!accountGroupId) return [];
  try {
    const { data } = await svc.from("group_members").select("user_id").eq("group_id", accountGroupId);
    return ((data ?? []) as Array<{ user_id?: string }>).map((r) => r.user_id).filter((v): v is string => typeof v === "string");
  } catch {
    return [];
  }
}

export interface CommissionBenefitsResult {
  payableCommissionCents: number;
  /** 经保底钳制后实际生效的会员减免（分；satisfaction 路据此累计月封顶计数） */
  membershipDiscountCents: number;
  holderUserId: string;
  voucherDiscountCents: number;
  voucherId: string | null;
}

/**
 * 佣金减免两道锁：① 会员 2.5%（月封顶/熔断同旧口径）经 8%/R3 10% 保底钳制；
 * ② 比例免服务费券（100%/50%）对钳制后实收再打折（直签、搭子、已结算佣金为 0 跳过）。
 * 自撮合屏蔽（benefitsShielded）命中时两道全跳过、仅保底与原佣金生效。
 */
export async function applyCommissionBenefits(
  svc: Svc,
  input: {
    providerId: string;
    demanderId: string;
    accountGroupId?: string | null;
    isDirectContract?: boolean;
    isZeroCommissionBuddy?: boolean;
    /** 第2-2A刀：定向单/复约建单禁叠比例免服务费券（会员付费减免照常）；缺省经 contractId 回落 loader 判定。 */
    isTargetedOrRepeat?: boolean;
    isHighRisk?: boolean;
    category?: string | null;
    /** 计佣基数（元，合同额 − 材料实票同口径），保底线以此为锚 */
    commissionableYuan: number;
    grossCommissionCents: number;
    benefitsShielded?: boolean;
    /** 批20 D：收银台未勾选 → 跳过比例免服务费券（会员减免照常）。 */
    skipFeeWaiver?: boolean;
    demandPartnerOrgId?: string | null;
    supplyPartnerOrgId?: string | null;
    contractId?: string;
    nowMs?: number;
    /** 结算路传 true：减免额经锁行 RPC 累计进 ¥150 月封顶（预览路恒 false 只读试算）。 */
    accrue?: boolean;
    /** 累计幂等标记（结算来源唯一键，如 commission_saved:<sourceType>:<sourceId>）。 */
    accrueKey?: string;
  },
): Promise<CommissionBenefitsResult> {
  const grossCents = Math.max(0, Math.round(input.grossCommissionCents));
  const base: CommissionBenefitsResult = {
    payableCommissionCents: grossCents,
    membershipDiscountCents: 0,
    holderUserId: input.providerId,
    voucherDiscountCents: 0,
    voucherId: null,
  };
  if (input.isDirectContract || input.isZeroCommissionBuddy || grossCents <= 0) return base;
  const nowMs = input.nowMs ?? Date.now();
  try {
    const eff = await loadEffectiveMembership(svc, input.providerId, { accountGroupId: input.accountGroupId, nowMs });
    base.holderUserId = eff.holderUserId;
    // 自撮合屏蔽：同组织互发互接/所有者重合 → 平台倒贴礼遇（会员减免+免服务费券）全跳过。
    let benefitsShielded = input.benefitsShielded === true;
    if (!benefitsShielded) {
      const supplyOrgId = input.supplyPartnerOrgId ?? (await resolveOrgIdForProvider(svc, input.providerId).catch(() => null));
      if (supplyOrgId || input.demandPartnerOrgId || input.demanderId === input.providerId) {
        const demanderOrgIds = await resolveOrgIdsForUser(svc, input.demanderId).catch(() => [] as string[]);
        benefitsShielded = isSelfMatch({
          demanderId: input.demanderId,
          providerId: input.providerId,
          demandPartnerOrgId: input.demandPartnerOrgId ?? null,
          supplyPartnerOrgId: supplyOrgId,
          demanderOrgIds,
        });
      }
    }
    if (!eff.view.active || benefitsShielded) return base;
    const signals = await detectAbuseSignals(svc, input.providerId, input.demanderId, nowMs);
    if (isAbuseCircuitTripped(signals)) return base;
    const highRisk = input.isHighRisk ?? isHighRiskForCommission(null, input.category);
    const grossYuan = grossCents / 100;
    const rawDiscountYuan = computeCommissionDiscount(grossYuan, eff.view.monthlyCommissionSavedYuan);
    if (rawDiscountYuan > 0) {
      const floored = applyCommissionFloor({
        amountYuan: Math.max(0, Number(input.commissionableYuan) || 0),
        commissionYuan: grossYuan,
        discountYuan: rawDiscountYuan,
        isHighRisk: highRisk,
      });
      base.membershipDiscountCents = Math.round(floored.appliedDiscountYuan * 100);
      base.payableCommissionCents = Math.max(0, Math.round(floored.payableCommissionYuan * 100));
      // 三路统一累计：锁行 RPC 按标记幂等且库内收口 ¥150 月封顶，实际累计可能小于候选减免。
      if (input.accrue && input.accrueKey && base.membershipDiscountCents > 0) {
        const accrued = await accrueCommissionSavedOnce(
          svc, base.holderUserId, base.membershipDiscountCents, input.accrueKey,
        );
        base.membershipDiscountCents = accrued;
        base.payableCommissionCents = Math.max(0, grossCents - accrued);
      }
    }
    // 第2-2A刀：定向单/复约建单禁叠平台补贴券（会员减免已在上文照常生效；调用方未显式传标记时按合同回落判定）。
    let subsidyBanned = input.isTargetedOrRepeat === true;
    if (!subsidyBanned && input.contractId) {
      try {
        subsidyBanned = (await loadContractBatch20Fields(svc, input.contractId)).isTargetedOrRepeat;
      } catch { /* 判定异常按不禁叠继续（与直签列缺席回落同口径） */ }
    }
    // 比例免服务费券：惰性确保当月券存在后消费（不开卡成员不发；熔断/自撮合已在上文跳过）。
    if (!input.skipFeeWaiver && !subsidyBanned && input.contractId && base.payableCommissionCents > 0) {
      try {
        await ensureMonthlyFeeWaiverVoucher(svc, eff.holderUserId, nowMs);
        const consumed = await consumeFeeWaiverVoucher(svc, eff.holderUserId, input.contractId, nowMs);
        if (consumed) {
          const waiver = applyFeeWaiverPct(base.payableCommissionCents, consumed.discountPct);
          base.voucherDiscountCents = waiver.discountCents;
          base.payableCommissionCents = waiver.payableCents;
          base.voucherId = consumed.voucherId;
        }
      } catch {
        /* 券服务缺席按无券原佣金 */
      }
    }
    return base;
  } catch {
    return base;
  }
}

async function getBalanceCents(svc: Svc, userId: string): Promise<number> {
  const { data } = await svc.from("provider_wallets").select("balance").eq("provider_id", userId).maybeSingle();
  return Math.round(Number((data as { balance?: number } | null)?.balance ?? 0) * 100);
}

export interface Batch20PostSettleResult {
  ledgerWritten: boolean;
  leaderSplitCents: number;
  promoFeeCents: number;
  selfMatch: boolean;
  replayed: boolean;
}

/**
 * 结算后记账（best-effort，全程吞错不回滚）：
 * 1) 三本账按实收佣金拆分落 commission_ledger_entries（直签 100% 底座）；以 (contract, source) 幂等。
 * 2) 活跃供给签约：按 agreed_split_pct 从本次服务方净得拆团队长份额（partner_split 双边日志）。
 * 3) 培育期需求推广：按实收佣金 × promo_fee_pct（默认 20%）付推广组织主（平台预算）。
 * 自撮合命中时仅跳过 3（平台付费），1/2 为组织自有资金口径照常。
 */
export async function writeBatch20PostSettlement(svc: Svc, input: {
  contractId: string;
  demandId?: string | null;
  demanderId: string;
  providerId: string;
  sourceType: "milestone" | "satisfaction" | "dispute";
  sourceId: string;
  payableCommissionCents: number;
  creditedNetCents: number;
  isDirectContract?: boolean;
  isZeroCommissionBuddy?: boolean;
  demandPartnerOrgId?: string | null;
  supplyPartnerOrgId?: string | null;
}): Promise<Batch20PostSettleResult> {
  const result: Batch20PostSettleResult = { ledgerWritten: false, leaderSplitCents: 0, promoFeeCents: 0, selfMatch: false, replayed: false };
  try {
    const supplyOrgId = input.supplyPartnerOrgId ?? (await resolveOrgIdForProvider(svc, input.providerId));
    let selfMatch = false;
    if (supplyOrgId || input.demandPartnerOrgId) {
      const demanderOrgIds = await resolveOrgIdsForUser(svc, input.demanderId);
      selfMatch = isSelfMatch({
        demanderId: input.demanderId,
        providerId: input.providerId,
        demandPartnerOrgId: input.demandPartnerOrgId ?? null,
        supplyPartnerOrgId: supplyOrgId,
        demanderOrgIds,
      });
    } else if (input.demanderId === input.providerId) {
      selfMatch = true;
    }
    result.selfMatch = selfMatch;

    // 幂等：本来源已落账本 → 整单重放跳过全部后置记账。
    const { data: existingLedger } = await svc
      .from("commission_ledger_entries")
      .select("id")
      .eq("contract_id", input.contractId)
      .eq("source_type", input.sourceType)
      .eq("source_id", input.sourceId)
      .limit(1);
    if (existingLedger && (existingLedger as unknown[]).length > 0) {
      result.replayed = true;
      return result;
    }

    const policy = await resolveCommissionPolicy().catch(() => null);
    const split = splitCommissionLedgers(Math.max(0, input.payableCommissionCents) / 100, {
      policy: policy ?? undefined,
      isDirectContract: input.isDirectContract === true,
    });
    const ledgerRows = [
      { ledger_kind: "base_platform", amount_yuan: split.baseYuan },
      { ledger_kind: "supply_perf", amount_yuan: split.supplyYuan },
      { ledger_kind: "demand_feedback", amount_yuan: split.demandYuan },
    ].filter((r) => r.amount_yuan > 0);
    if (ledgerRows.length > 0) {
      const { error } = await svc.from("commission_ledger_entries").insert(
        ledgerRows.map((r) => ({
          contract_id: input.contractId,
          demand_id: input.demandId ?? null,
          source_type: input.sourceType,
          source_id: input.sourceId,
          ledger_kind: r.ledger_kind,
          amount_yuan: r.amount_yuan,
          provider_id: input.providerId,
          customer_id: input.demanderId,
          partner_org_id: supplyOrgId ?? null,
        })),
      );
      if (!error) result.ledgerWritten = true;
    }

    // 供给团队内部分润拆账（成员自己的钱：直签预设分润同走此路；自撮合照常）。
    if (supplyOrgId && input.creditedNetCents > 0) {
      const org = await loadOrganization(svc, supplyOrgId).catch(() => null);
      const member = org ? await getActivePartnerMember(svc, supplyOrgId, input.providerId) : null;
      const leaderId = org?.owner_user_id;
      if (org && member && leaderId && leaderId !== input.providerId && member.agreed_split_pct != null && member.agreed_at) {
        const { leaderCents } = computeLeaderSplitCents(input.creditedNetCents, Number(member.agreed_split_pct));
        const marker = `batch20:${input.sourceType}:${input.sourceId}:supply-split`;
        if (leaderCents > 0) {
          // 原子扣贷：按幂等键防重放；先试全额，余额不足按当前余额部分拆（与旧口径一致）。
          let actual = 0;
          const debitedFull = await debitWalletAtomic(svc, input.providerId, leaderCents, {
            type: "partner_split", orderId: input.contractId,
            description: `合作组织内部分润拆账（${marker}）：团队长份额 ¥${leaderCents / 100}`,
            idempotencyKey: `${marker}:debit`,
          });
          if (debitedFull) {
            actual = leaderCents;
          } else {
            const balanceNow = await getBalanceCents(svc, input.providerId);
            const partial = Math.min(leaderCents, Math.max(0, balanceNow));
            if (partial > 0 && await debitWalletAtomic(svc, input.providerId, partial, {
              type: "partner_split", orderId: input.contractId,
              description: `合作组织内部分润拆账（${marker}）：团队长份额 ¥${partial / 100}`,
              idempotencyKey: `${marker}:debit`,
            })) {
              actual = partial;
            }
          }
          if (actual > 0) {
            await creditWalletAtomic(svc, leaderId, actual, {
              type: "partner_split", orderId: input.contractId,
              description: `合作组织团队长分润入账（${marker}）：¥${actual / 100}`,
              idempotencyKey: `${marker}:credit`,
            });
            result.leaderSplitCents = actual;
          }
        }
      }
    }

    // 培育期需求推广费（直签禁叠加、自撮合屏蔽；佣金为 0 无可分）。
    if (
      input.demandPartnerOrgId &&
      !input.isDirectContract &&
      !input.isZeroCommissionBuddy &&
      !selfMatch &&
      input.payableCommissionCents > 0
    ) {
      const org = await loadOrganization(svc, input.demandPartnerOrgId).catch(() => null);
      if (org && org.status === "active" && (!org.capabilities?.length || org.capabilities.includes("promotion"))) {
        const { count } = await svc
          .from("contracts")
          .select("id", { count: "exact", head: true })
          .eq("demand_partner_org_id", org.id)
          .eq("fund_status", "SETTLED")
          .neq("id", input.contractId);
        const within = isWithinCultivation({
          orgCreatedAtMs: org.created_at ? Date.parse(org.created_at) : Date.now(),
          nowMs: Date.now(),
          attributedOrderCount: count ?? 0,
          cultivationDays: org.cultivation_days,
          cultivationMaxOrders: org.cultivation_max_orders,
        });
        if (within) {
          const feeCents = computePromoFeeCents(input.payableCommissionCents, Number(org.promo_fee_pct ?? 20));
          const marker = `batch20:${input.sourceType}:${input.sourceId}:promo-fee`;
          if (feeCents > 0) {
            const creditedPromo = await creditWalletAtomic(svc, org.owner_user_id, feeCents, {
              type: "partner_split", orderId: input.contractId,
              description: `培育期推广服务费入账（${marker}）：¥${feeCents / 100}`,
              idempotencyKey: marker,
            });
            if (creditedPromo) result.promoFeeCents = feeCents;
          }
        }
      }
    }
    // 批21：已接受但未即时转账的主动自赔，在结算时从服务方钱包扣退买家（免违约扣分口径不变）
    try {
      const { applyAcceptedGoodwillAtSettlement } = await import("@/lib/remote/service");
      await applyAcceptedGoodwillAtSettlement(svc, input.contractId);
    } catch { /* 自赔扣退缺席不阻断主结算 */ }
    return result;
  } catch (e) {
    console.warn("[batch20] post-settlement hooks skipped:", e instanceof Error ? e.message : String(e));
    return result;
  }
}
