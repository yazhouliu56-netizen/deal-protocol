import { getConfig } from "@/lib/platform/config";
import { receiveChannelFee } from "@/lib/channel-fee";
import { autoVerdict, type DisputeReason } from "@/base/order/dispute";

/**
 * 13A 争议结算助手：按退款比例原子结算（和解接受 与 管理员裁决共用）。
 * 口径与逐期放款同源：实得 = 可分配额 − 佣金 − 通道费；钱包直写 + wallet_logs + split_records 三件套；
 * 争议行 CAS 关闭（仅 OPEN 可结），合同 fund_status → SETTLED，双向通知。
 */

/** 自由文本原因 → 官方枚举（映射不上走 force-majeure 均摊上限 50）。 */
export function mapReasonEnum(reasonText: string | null | undefined): DisputeReason {
  const t = String(reasonText ?? "");
  if (/未到|爽约|no-show/i.test(t)) return "no-show";
  if (/迟到|早退|超时|late/i.test(t)) return "late";
  if (/缺失|损坏|未交付|deliverable/i.test(t)) return "deliverable-missing";
  if (/不符|不一致|效果|质量|mismatch/i.test(t)) return "result-mismatch";
  if (/变更|取消|demand/i.test(t)) return "demander-change";
  return "force-majeure";
}

/** 和解提议比例上限（复用 base 规则：全责类 100、协商类 60/50、需求方变更 0）。 */
export function proposalCapForReason(reasonText: string | null | undefined): number {
  const v = autoVerdict(mapReasonEnum(reasonText));
  if (v.money.type === "fullrefund") return 100;
  if (v.money.type === "negotiate") return v.money.maxPct;
  return 0;
}

import type { SupabaseClient } from "@supabase/supabase-js";
type Svc = SupabaseClient;

export interface DisputeSettlementResult {
  refundYuan: number;
  providerNetYuan: number;
  platformFeeYuan: number;
}

export async function settleDisputeByRatio(
  svc: Svc,
  disputeId: string,
  refundRatioPct: number,
  opts: { source: "proposal" | "admin"; resolutionNote: string },
): Promise<DisputeSettlementResult> {
  const { data: dispute } = await svc.from("disputes").select("*").eq("id", disputeId).maybeSingle();
  const d = dispute as {
    id: string; contract_id: string; status: string; initiator_id?: string;
  } | null;
  if (!d?.id) throw new Error("DISPUTE_NOT_FOUND");
  if (d.status !== "OPEN") throw new Error("DISPUTE_ALREADY_RESOLVED");

  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, amount, fund_status, terms")
    .eq("id", d.contract_id)
    .maybeSingle();
  const c = contract as {
    id: string; customer_id: string | null; provider_id: string | null; amount: number | null; fund_status: string | null; terms?: unknown;
  } | null;
  if (!c?.customer_id || !c?.provider_id) throw new Error("CONTRACT_NOT_FOUND");

  const totalCents = Math.round(Number(c.amount ?? 0) * 100);
  const ratio = Math.max(0, Math.min(100, refundRatioPct));
  const refundCents = Math.round((totalCents * ratio) / 100);
  const providerGrossCents = Math.max(0, totalCents - refundCents);

  let commissionRate = 0;
  let channelRates = { wechat: 0, alipay: 0, stripe: 0 };
  try {
    const cfg = await getConfig();
    const r = cfg.fees.commissionRate ?? 0;
    commissionRate = Number.isFinite(r) && r >= 0 && r <= 1 ? r : 0;
    channelRates = cfg.fees.channelRates ?? channelRates;
  } catch {
    /* 免费政策方向 fail-safe */
  }
  let channelFeeCents = 0;
  try {
    const { data: payRows } = await svc
      .from("payments")
      .select("provider, amount")
      .eq("contract_id", c.id)
      .eq("status", "SUCCEEDED")
      .order("created_at", { ascending: false })
      .limit(1);
    const payRow = ((payRows ?? []) as { provider?: string }[])[0];
    if (payRow?.provider && providerGrossCents > 0) {
      channelFeeCents = Math.round(receiveChannelFee(payRow.provider, providerGrossCents / 100, channelRates).fee * 100);
    }
  } catch {
    /* 通道缺席回落 0 */
  }
  // 批20：合同批20列（直签/家庭/双侧组织归因）独立.load，缺列回落 terms 快照标志。
  let b20AccountGroupId: string | null = null;
  let b20IsDirect = false;
  let b20DemandOrgId: string | null = null;
  let b20SupplyOrgId: string | null = null;
  let b20Buddy = false;
  let b20FeeWaiverOptOut = false;
  try {
    const { loadContractBatch20Fields } = await import("@/lib/settlement/batch20");
    const f = await loadContractBatch20Fields(svc, c.id, c.terms);
    b20AccountGroupId = f.accountGroupId;
    b20IsDirect = f.isDirectContract;
    b20DemandOrgId = f.demandPartnerOrgId;
    b20SupplyOrgId = f.supplyPartnerOrgId;
    b20Buddy = f.isZeroCommissionBuddy;
    b20FeeWaiverOptOut = f.feeWaiverOptOut;
  } catch { /* 批20列缺席按普通单 */ }
  // 批11 三维抽佣：建约快照按可分配额比例分摊（无快照对合同总额现算），与逐期/整单同源。
  let commissionOnGross = Math.round(providerGrossCents * commissionRate);
  try {
    const { commissionCentsForContractBase } = await import("@/lib/pricing/commission-resolve");
    let termsCategory: string | null = null;
    try {
      const parsed = typeof c.terms === "string" ? JSON.parse(c.terms) : c.terms;
      termsCategory = (parsed as { category?: string | null } | null)?.category ?? null;
    } catch { /* 解析失败按缺席处理 */ }
    commissionOnGross = (await commissionCentsForContractBase({
      contractAmountCents: totalCents,
      baseAmountCents: providerGrossCents,
      contractTerms: c.terms,
      category: termsCategory,
      isDirectContract: b20IsDirect || undefined,
      isZeroCommissionBuddy: b20Buddy || undefined,
      svc,
    })).commissionCents;
  } catch {
    /* 解析异常回落扁平率口径 */
  }
  // 批20 会员减免（争议结算同口径：保底钳制 + 免服务费券，直签禁补贴/自撮合屏蔽；本路不累计封顶计数）
  try {
    const { applyCommissionBenefits } = await import("@/lib/settlement/batch20");
    let b20Category: string | null = null;
    try {
      const parsed = typeof c.terms === "string" ? JSON.parse(c.terms) : c.terms;
      b20Category = (parsed as { category?: string | null } | null)?.category ?? null;
    } catch { /* 类目缺席按非高敏 */ }
    const benefits = await applyCommissionBenefits(svc, {
      providerId: c.provider_id,
      demanderId: c.customer_id,
      accountGroupId: b20AccountGroupId,
      isDirectContract: b20IsDirect,
      isZeroCommissionBuddy: b20Buddy,
      skipFeeWaiver: b20FeeWaiverOptOut,
      category: b20Category,
      commissionableYuan: providerGrossCents / 100,
      grossCommissionCents: commissionOnGross,
      demandPartnerOrgId: b20DemandOrgId,
      supplyPartnerOrgId: b20SupplyOrgId,
      contractId: c.id,
    });
    commissionOnGross = benefits.payableCommissionCents;
  } catch {
    /* 会员服务缺席零漂移 */
  }
  const providerNetCents = Math.max(0, providerGrossCents - commissionOnGross - channelFeeCents);
  const platformCents = totalCents - refundCents - providerNetCents;
  const providerNetYuan = providerNetCents / 100;

  // 钱包入账（先确保行存在）。
  const { data: w } = await svc.from("provider_wallets").select("balance").eq("provider_id", c.provider_id).maybeSingle();
  if (!w) {
    await svc.from("provider_wallets").insert({ provider_id: c.provider_id, balance: 0 });
  }
  const before = Number((w as { balance?: number } | null)?.balance ?? 0);
  const after = Math.round((before + providerNetYuan) * 100) / 100;
  if (providerNetCents > 0) {
    const { error: creditErr } = await svc
      .from("provider_wallets")
      .update({ balance: after, updated_at: new Date().toISOString() })
      .eq("provider_id", c.provider_id);
    if (creditErr) throw new Error(`CREDIT_FAILED:${creditErr.message}`);
    const { error: logErr } = await svc.from("wallet_logs").insert({
      provider_id: c.provider_id,
      amount: providerNetYuan,
      type: "dispute_settlement",
      order_id: c.id,
      description: `争议和解结算: 合同 ${c.id} 退款 ¥${(refundCents / 100).toFixed(2)}，服务方实得 ¥${providerNetYuan.toFixed(2)}（${opts.source === "proposal" ? "和解" : "平台裁决"}）`,
    });
    if (logErr) throw new Error(`LEDGER_FAILED:${logErr.message}`);
  }
  if (commissionOnGross > 0) {
    await svc.from("transactions").insert({
      user_id: c.provider_id,
      type: "COMMISSION",
      amount: -(commissionOnGross / 100),
      balance_before: before,
      balance_after: after,
      description: `争议结算佣金: 合同 ${c.id}`,
    });
  }
  // 批20 后置记账：三本账落行 + 供给团队拆账 + 培育期推广费（best-effort，失败不回滚主结算）。
  try {
    const { writeBatch20PostSettlement } = await import("@/lib/settlement/batch20");
    await writeBatch20PostSettlement(svc, {
      contractId: c.id,
      demanderId: c.customer_id,
      providerId: c.provider_id,
      sourceType: "dispute",
      sourceId: disputeId,
      payableCommissionCents: commissionOnGross,
      creditedNetCents: providerNetCents,
      isDirectContract: b20IsDirect,
      isZeroCommissionBuddy: b20Buddy,
      demandPartnerOrgId: b20DemandOrgId,
      supplyPartnerOrgId: b20SupplyOrgId,
    });
  } catch { /* 后置记账失败不阻断结算结论 */ }

  const outBase = c.id.slice(0, 24);
  const splitRows = [
    ...(providerNetCents > 0
      ? [{
          split_no: `sp-${outBase}-dprov`.slice(0, 32),
          order_no: c.id,
          out_order_no: `${outBase}-dprov`.slice(0, 40),
          receiver_mchid: "PROVIDER",
          receiver_type: "PROVIDER",
          split_amount: providerNetCents,
          status: "SUCCESS",
          retry_count: 0,
        }]
      : []),
    ...(refundCents > 0
      ? [{
          split_no: `sp-${outBase}-dcust`.slice(0, 32),
          order_no: c.id,
          out_order_no: `${outBase}-dcust`.slice(0, 40),
          receiver_mchid: "CUSTOMER",
          receiver_type: "CUSTOMER",
          split_amount: refundCents,
          status: "SUCCESS",
          retry_count: 0,
        }]
      : []),
    ...(platformCents > 0
      ? [{
          split_no: `sp-${outBase}-dplat`.slice(0, 32),
          order_no: c.id,
          out_order_no: `${outBase}-dplat`.slice(0, 40),
          receiver_mchid: "PLATFORM",
          receiver_type: "PLATFORM",
          split_amount: platformCents,
          status: "SUCCESS",
          retry_count: 0,
        }]
      : []),
  ];
  if (splitRows.length > 0) {
    const { error: splitErr } = await svc.from("split_records").insert(splitRows);
    if (splitErr && String(splitErr.code) !== "23505" && !String(splitErr.message).includes("duplicate")) {
      throw new Error(`SPLIT_FAILED:${splitErr.message}`);
    }
  }

  // CAS 关闭争议（仅 OPEN 行可结）。
  // 模块7：结案理由附精确金额（退款/实得/平台费），用户端列表与合同页据此明示分账结果。
  const patch: Record<string, unknown> = {
    status: "RESOLVED",
    resolution: `${opts.resolutionNote}（退款 ¥${(refundCents / 100).toFixed(2)}，服务方实得 ¥${providerNetYuan.toFixed(2)}，平台费 ¥${(platformCents / 100).toFixed(2)}）`,
    ...(opts.source === "proposal" ? { proposal_status: "accepted" } : {}),
  };
  const { data: closed, error: closeErr } = await svc
    .from("disputes")
    .update(patch)
    .eq("id", disputeId)
    .eq("status", "OPEN")
    .select("id");
  if (closeErr || !closed || (closed as unknown[]).length === 0) {
    throw new Error("DISPUTE_ALREADY_RESOLVED");
  }

  // 批19A：争议结算同写 settled_at（结案权威戳）+ 评价冷静期解锁时刻
  const settledIso19 = new Date().toISOString();
  let unlockPatch19: { review_unlock_at: string } = { review_unlock_at: settledIso19 };
  try {
    const { reviewUnlockPatch } = await import("@/lib/review/cooldown");
    unlockPatch19 = await reviewUnlockPatch(svc, c.id, Date.parse(settledIso19), { terms: c.terms });
  } catch {
    /* 冷静期计算失败按结算时刻解锁（不误锁，#10） */
  }
  await svc
    .from("contracts")
    .update({ fund_status: "SETTLED", dispute_status: "RESOLVED", completed_at: settledIso19, settled_at: settledIso19, ...unlockPatch19 })
    .eq("id", c.id)
    .in("fund_status", ["HELD", "PENDING_HELD"]);

  // 批17B：争议结算同样落质保到期戳（快照天数起算；失败不回滚结案）
  try {
    const { computeWarrantyExpiresPatch } = await import("@/lib/warranty/core");
    const wp = await computeWarrantyExpiresPatch(svc, c.id);
    if (Object.keys(wp).length > 0) {
      await svc.from("contracts").update(wp).eq("id", c.id);
    }
  } catch {
    /* 质保落戳 best-effort，读取侧按 settled_at+天数现算兜底 */
  }

  // 模块4 真退款：退款部分经统一退款服务原路退回并落退款流水（未托管则自动跳过）
  if (refundCents > 0) {
    try {
      const { refundEscrow } = await import("@/lib/payment/refund-service");
      await refundEscrow({ contractId: c.id, amountYuan: refundCents / 100, reason: "dispute_settlement" });
    } catch {
      /* 退款失败不回滚结算结论，由退款流水 FAILED 行留痕供对账 */
    }
  }

  const notes = [
    { user_id: c.customer_id, title: "争议已和解/裁决结案", content: `合同争议已结算：退款 ¥${(refundCents / 100).toFixed(2)}。${opts.resolutionNote}`, type: "dispute_resolved" },
    { user_id: c.provider_id, title: "争议已和解/裁决结案", content: `合同争议已结算：您实得 ¥${providerNetYuan.toFixed(2)} 已入钱包。${opts.resolutionNote}`, type: "dispute_resolved" },
  ];
  await svc.from("notifications").insert(notes).then(() => {}, () => {});

  try {
    const { writeSystemEvent } = await import("@/lib/chat/system-event");
    await writeSystemEvent(
      c.id,
      `争议${opts.source === "proposal" ? "和解" : "裁决"}结算完成：退款 ¥${(refundCents / 100).toFixed(2)}，服务方实得 ¥${providerNetYuan.toFixed(2)}。`,
      svc,
    );
  } catch {
    /* 系统事件失败绝不阻塞结算结论 */
  }

  return {
    refundYuan: refundCents / 100,
    providerNetYuan,
    platformFeeYuan: platformCents / 100,
  };
}
