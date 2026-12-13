import { NextResponse } from "next/server";
import { withAuth } from "@/lib/api-auth";
import { getServiceClient } from "@/lib/supabase-client";

/**
 * 13A 资金概览（脱离遗留 orders 老表，全部走现行账本）：
 * - availableBalance：provider_wallets.balance 直读（无行 = 0，不再回落老表估算）；
 * - inEscrowAmount：该服务方在现行 contracts 中 PENDING_HELD 担保总额；
 * - totalEarned：wallet_logs 入账合计（milestone_payout/satisfaction_*），
 *   无日志时回落 split_records 服务方分润合计（同钱双记只取一侧，防双计）；
 * - pendingWithdrawAmount：withdrawal_requests pending 合计；
 * - flows/withdrawals：近期流水（标题经 contracts→demands 关联）与提现记录（账号脱敏）。
 */
const PAYOUT_LOG_TYPES = ["milestone_payout", "satisfaction_base", "satisfaction_hold_release"];

function maskAccount(acc: string): string {
  const s = String(acc ?? "");
  if (s.length <= 4) return "****";
  return `****${s.slice(-4)}`;
}

export const GET = withAuth(async (_request: Request, user) => {
  try {
    const supabase = getServiceClient();

    const { data: wallet } = await supabase
      .from("provider_wallets")
      .select("balance")
      .eq("provider_id", user.id)
      .maybeSingle();
    const availableBalance = Number((wallet as { balance?: number } | null)?.balance ?? 0);

    const { data: escrowContracts } = await supabase
      .from("contracts")
      .select("id, amount")
      .eq("provider_id", user.id)
      .eq("fund_status", "HELD");
    const escrowList = (escrowContracts ?? []) as Array<{ id: string; amount: number }>;
    const inEscrowAmount = escrowList.reduce((s, c) => s + (Number(c.amount) || 0), 0);

    const { data: payoutLogs } = await supabase
      .from("wallet_logs")
      .select("amount")
      .eq("provider_id", user.id)
      .in("type", PAYOUT_LOG_TYPES);
    const logsTotal = ((payoutLogs ?? []) as Array<{ amount: number }>).reduce(
      (s, l) => s + Math.max(0, Number(l.amount) || 0),
      0,
    );

    let splitTotal = 0;
    const { data: settledContracts } = await supabase
      .from("contracts")
      .select("id")
      .eq("provider_id", user.id)
      .eq("fund_status", "SETTLED");
    const settledList = (settledContracts ?? []) as Array<{ id: string }>;
    if (logsTotal <= 0) {
      const cids = settledList.map((c) => c.id);
      if (cids.length > 0) {
        const { data: splits } = await supabase
          .from("split_records")
          .select("split_amount")
          .in("order_no", cids)
          .eq("receiver_type", "PROVIDER");
        splitTotal = ((splits ?? []) as Array<{ split_amount: number }>).reduce(
          (s, r) => s + (Number(r.split_amount) || 0) / 100,
          0,
        );
      }
    }
    const totalEarned = logsTotal > 0 ? logsTotal : splitTotal;

    const { data: pendingReqs } = await supabase
      .from("withdrawal_requests")
      .select("amount")
      .eq("provider_id", user.id)
      .eq("status", "pending");
    const pendingWithdrawAmount = ((pendingReqs ?? []) as Array<{ amount: number }>).reduce(
      (s, r) => s + (Number(r.amount) || 0),
      0,
    );

    const { data: recentLogs } = await supabase
      .from("wallet_logs")
      .select("id, amount, type, description, order_id, created_at")
      .eq("provider_id", user.id)
      .order("created_at", { ascending: false })
      .limit(20);
    const flowsRaw = (recentLogs ?? []) as Array<{
      id: string; amount: number; type: string; description: string | null; order_id: string | null; created_at: string;
    }>;
    const contractIds = [...new Set(flowsRaw.map((f) => f.order_id).filter(Boolean))] as string[];
    const titleByContract = new Map<string, string>();
    if (contractIds.length > 0) {
      const { data: cs } = await supabase
        .from("contracts")
        .select("id, demand_id")
        .in("id", contractIds);
      const demandIds = ((cs ?? []) as Array<{ id: string; demand_id: string }>).map((c) => c.demand_id).filter(Boolean);
      const titleByDemand = new Map<string, string>();
      if (demandIds.length > 0) {
        const { data: ds } = await supabase.from("demands").select("id, title").in("id", demandIds);
        for (const d of (ds ?? []) as Array<{ id: string; title: string }>) titleByDemand.set(d.id, d.title);
      }
      for (const c of (cs ?? []) as Array<{ id: string; demand_id: string }>) {
        titleByContract.set(c.id, titleByDemand.get(c.demand_id) ?? "合同结算");
      }
    }
    const flows = flowsRaw.map((f) => ({
      id: f.id,
      amount: Number(f.amount) || 0,
      type: f.type,
      description: f.description,
      created_at: f.created_at,
      contractId: f.order_id,
      contractTitle: f.order_id ? (titleByContract.get(f.order_id) ?? null) : null,
    }));

    const { data: recentWithdrawals } = await supabase
      .from("withdrawal_requests")
      .select("id, amount, channel, account_info, status, created_at, reject_reason, payout_ref, payout_remark, decided_at")
      .eq("provider_id", user.id)
      .order("created_at", { ascending: false })
      .limit(20);
    const withdrawals = ((recentWithdrawals ?? []) as Array<{
      id: string; amount: number; channel: string; account_info: string; status: string; created_at: string;
      reject_reason?: string | null; payout_ref?: string | null; payout_remark?: string | null; decided_at?: string | null;
    }>).map((w) => ({
      id: w.id,
      amount: Number(w.amount) || 0,
      channel: w.channel,
      account: maskAccount(w.account_info),
      status: w.status,
      created_at: w.created_at,
      rejectReason: w.reject_reason ?? null,
      payoutRef: w.payout_ref ?? null,
      payoutRemark: w.payout_remark ?? null,
      decidedAt: w.decided_at ?? null,
    }));

    // 模块4 买家账单：托管支出（payments 成功行）+ 锁款中（本人为需求方 HELD 合计）+ 退款到账（REFUNDED 行）
    // + ¥1 诚意发布金逐笔（付/退/没收），与卖家三卡同页双边展示。
    const { data: buyerContracts } = await supabase
      .from("contracts")
      .select("id, amount, fund_status, demand_id")
      .eq("customer_id", user.id)
      .limit(500);
    const buyerContractRows = (buyerContracts ?? []) as Array<{ id: string; amount: number; fund_status: string; demand_id: string | null }>;
    const buyerEscrowLockedAmount = buyerContractRows
      .filter((c) => c.fund_status === "HELD")
      .reduce((s, c) => s + (Number(c.amount) || 0), 0);
    const buyerContractIds = buyerContractRows.map((c) => c.id);
    const buyerTitleByContract = new Map<string, string>();
    {
      const dids = [...new Set(buyerContractRows.map((c) => c.demand_id).filter(Boolean))] as string[];
      if (dids.length > 0) {
        const { data: ds } = await supabase.from("demands").select("id, title").in("id", dids);
        const tByD = new Map(((ds ?? []) as Array<{ id: string; title: string }>).map((d) => [d.id, d.title]));
        for (const c of buyerContractRows) buyerTitleByContract.set(c.id, (c.demand_id && tByD.get(c.demand_id)) || "合同托管");
      }
    }
    type BuyerFlow = {
      id: string; kind: string; label: string; signedAmount: number; ref: string | null;
      channel: string | null; created_at: string; contractId: string | null; title: string | null;
    };
    const buyerFlows: BuyerFlow[] = [];
    let escrowPaidTotal = 0;
    let refundedTotal = 0;
    if (buyerContractIds.length > 0) {
      const { data: pays } = await supabase
        .from("payments")
        .select("id, contract_id, channel, amount, status, provider_payment_id, created_at")
        .in("contract_id", buyerContractIds)
        .in("status", ["SUCCEEDED", "REFUNDED"])
        .order("created_at", { ascending: false })
        .limit(100);
      for (const p of (pays ?? []) as Array<Record<string, unknown>>) {
        const amt = Number(p.amount ?? 0) || 0;
        if (p.status === "SUCCEEDED") {
          escrowPaidTotal += amt;
          buyerFlows.push({
            id: String(p.id), kind: "escrow_pay", label: "托管付款",
            signedAmount: -amt, ref: p.provider_payment_id ? String(p.provider_payment_id) : null,
            channel: p.channel ? String(p.channel) : null, created_at: String(p.created_at ?? ""),
            contractId: String(p.contract_id ?? ""), title: buyerTitleByContract.get(String(p.contract_id)) ?? null,
          });
        } else {
          refundedTotal += amt;
          buyerFlows.push({
            id: String(p.id), kind: "escrow_refund", label: "退款到账",
            signedAmount: amt, ref: p.provider_payment_id ? String(p.provider_payment_id) : null,
            channel: p.channel ? String(p.channel) : null, created_at: String(p.created_at ?? ""),
            contractId: String(p.contract_id ?? ""), title: buyerTitleByContract.get(String(p.contract_id)) ?? null,
          });
        }
      }
    }
    const { data: deposits } = await supabase
      .from("demand_publish_deposits")
      .select("id, demand_id, amount, status, payment_ref, refund_ref, created_at")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(20);
    const depRows = (deposits ?? []) as Array<Record<string, unknown>>;
    if (depRows.length > 0) {
      const dids = [...new Set(depRows.map((d) => d.demand_id).filter(Boolean))] as string[];
      const titleByDemand2 = new Map<string, string>();
      if (dids.length > 0) {
        const { data: ds } = await supabase.from("demands").select("id, title").in("id", dids);
        for (const d of (ds ?? []) as Array<{ id: string; title: string }>) titleByDemand2.set(d.id, d.title);
      }
      for (const d of depRows) {
        const amt = Number(d.amount ?? 1) || 1;
        const title = d.demand_id ? (titleByDemand2.get(String(d.demand_id)) ?? null) : null;
        if (d.status === "refunded") {
          buyerFlows.push({
            id: `dep-refund-${d.id}`, kind: "deposit_refund", label: "诚意发布金退还",
            signedAmount: amt, ref: d.refund_ref ? String(d.refund_ref) : null, channel: "mock",
            created_at: String(d.created_at ?? ""), contractId: null, title,
          });
        } else if (d.status === "forfeited") {
          buyerFlows.push({
            id: `dep-forfeit-${d.id}`, kind: "deposit_forfeit", label: "诚意发布金不予退回",
            signedAmount: -amt, ref: d.payment_ref ? String(d.payment_ref) : null, channel: "mock",
            created_at: String(d.created_at ?? ""), contractId: null, title,
          });
        } else {
          buyerFlows.push({
            id: `dep-pay-${d.id}`, kind: "deposit_pay", label: "诚意发布金支付",
            signedAmount: -amt, ref: d.payment_ref ? String(d.payment_ref) : null, channel: "mock",
            created_at: String(d.created_at ?? ""), contractId: null, title,
          });
        }
      }
    }
    buyerFlows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));

    return NextResponse.json({
      success: true,
      data: {
        availableBalance,
        inEscrowAmount,
        totalInEscrow: inEscrowAmount,
        totalEarned,
        pendingWithdrawAmount,
        pendingWithdrawal: pendingWithdrawAmount,
        activeEscrowOrderCount: escrowList.length,
        completedContractCount: settledList.length,
        splitTotal,
        flows,
        withdrawals,
        buyer: {
          escrowPaidTotal: Math.round(escrowPaidTotal * 100) / 100,
          escrowLockedAmount: Math.round(buyerEscrowLockedAmount * 100) / 100,
          refundedTotal: Math.round(refundedTotal * 100) / 100,
          flows: buyerFlows.slice(0, 30),
        },
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: (err instanceof Error ? err.message : String(err)) || "获取资金概览失败" },
      { status: 500 },
    );
  }
});
