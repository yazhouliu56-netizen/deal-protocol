import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";
import { applyCommissionFloor } from "@/base/pricing/commission";
import { applyFeeWaiverPct, computeCommissionDiscount } from "@/lib/membership/core";
import {
  findUsableFeeWaiverVoucher,
  findUsableRescheduleCard,
  loadEffectiveMembership,
} from "@/lib/membership/service";
import { loadContractBatch20Fields, resolveHouseholdMemberIds } from "@/lib/settlement/batch20";

/**
 * 批20 D 收银台预读（只读不消费）：服务方有效会员比例免服务费券预估抵扣额，
 * 以及本人/同家庭可用改期豁免卡。结算真实抵扣走 settlement/batch20 同源公式：
 * 会员 2.5%（保底钳制）后，再按券比例抵扣平台服务费（平台贴补，不扣服务方工钱）。
 * 直签通道禁补贴：available 恒 false。
 */
export const GET = withAuth(async (_req, user, ...args) => {
  const contractId = (await (args[0] as { params: Promise<{ id: string }> }).params).id;
  const svc = getServiceClient();
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, terms, account_group_id")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    customer_id?: string; provider_id?: string; terms?: unknown; account_group_id?: string | null;
  } | null;
  if (!c || (c.customer_id !== user.id && c.provider_id !== user.id)) {
    return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  }

  const fields = await loadContractBatch20Fields(svc, contractId, c.terms).catch(() => null);
  const groupId = fields?.accountGroupId ?? c.account_group_id ?? null;

  const empty = {
    available: false,
    discountPct: null as number | null,
    estimatedDiscountYuan: null as number | null,
    waiverCardAvailable: false,
    isDirectContract: fields?.isDirectContract ?? false,
  };
  // 第2-2A刀：定向单/复约建单禁叠免服务费券（与直签/搭子同走 available=false 空预读，豁免卡仍单独判定）。
  if (!c.provider_id || fields?.isDirectContract || fields?.isZeroCommissionBuddy || fields?.isTargetedOrRepeat) {
    // 豁免卡可用性与直签无关，单独判定
    try {
      const members = await resolveHouseholdMemberIds(svc, groupId);
      const card = await findUsableRescheduleCard(svc, [user.id, ...members]);
      return NextResponse.json({ ...empty, waiverCardAvailable: !!card });
    } catch {
      return NextResponse.json(empty);
    }
  }

  try {
    const eff = await loadEffectiveMembership(svc, c.provider_id, { accountGroupId: groupId });
    const voucher = eff.view.active ? await findUsableFeeWaiverVoucher(svc, eff.holderUserId) : null;
    const members = await resolveHouseholdMemberIds(svc, groupId);
    const card = await findUsableRescheduleCard(svc, [user.id, ...members]);

    let estimatedDiscountYuan: number | null = null;
    if (voucher && eff.view.active) {
      const terms = (typeof c.terms === "string" ? JSON.parse(c.terms) : c.terms) as
        | { commission?: { commissionYuan?: number }; amountYuan?: number }
        | null;
      const grossYuan = Number(terms?.commission?.commissionYuan ?? 0);
      const amountYuan = Number(terms?.amountYuan ?? 0);
      if (grossYuan > 0 && amountYuan > 0) {
        const rawDiscount = computeCommissionDiscount(grossYuan, eff.view.monthlyCommissionSavedYuan);
        const floored = applyCommissionFloor({
          amountYuan,
          commissionYuan: grossYuan,
          discountYuan: rawDiscount,
        });
        const payableCents = Math.round(floored.payableCommissionYuan * 100);
        const waiver = applyFeeWaiverPct(payableCents, voucher.discountPct);
        estimatedDiscountYuan = waiver.discountCents / 100;
      }
    }

    return NextResponse.json({
      available: !!voucher,
      discountPct: voucher?.discountPct ?? null,
      estimatedDiscountYuan,
      waiverCardAvailable: !!card,
      isDirectContract: false,
    });
  } catch {
    return NextResponse.json(empty);
  }
});
