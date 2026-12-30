import { NextResponse } from "next/server";
import {
  getPaymentRegistry,
} from "@/adapters/payment/registry";
import { getServiceClient } from "@/lib/supabase-client";
import { addContractEvent } from "@/lib/contract/events";
import { writeSystemEvent } from "@/lib/chat/system-event";
import { emitEvent } from "@/lib/event-bus";
import { confirmAddendumPaid, findAddendumPaymentCandidate } from "@/lib/contract/addendums";
import { findProxyPayerForContract } from "@/lib/household/proxy-pay";

export async function POST(request: Request) {
  const rawBody = await request.text();
  const params: Record<string, string> = {};
  for (const part of rawBody.split('&')) {
    const [k, v] = part.split('=');
    params[decodeURIComponent(k)] = decodeURIComponent(v || '');
  }

  // P1-5 改道：验签经 PaymentRegistry 沙盒变体通道（宽松验签 + 占位放行守恒）
  const verified = await getPaymentRegistry().get("alipay", "sandbox").verifyWebhook({ params });
  if (!verified.success) {
    return NextResponse.json({ error: "signature verification failed" }, { status: 400 });
  }

  const tradeStatus = params.trade_status;
  if (tradeStatus !== 'TRADE_SUCCESS' && tradeStatus !== 'TRADE_FINISHED') {
    try {
      const failSvc = getServiceClient();
      await failSvc.from("split_records").update({ status: "FAILED", channel_response: params, error_code: tradeStatus }).eq("out_order_no", params.out_trade_no ?? "");
    } catch {}
    return NextResponse.json({ error: "invalid trade status" }, { status: 400 });
  }

  const tradeNo = params.trade_no;
  const outTradeNo = params.out_trade_no;

  if (!tradeNo || !outTradeNo) {
    return NextResponse.json({ error: "missing trade_no or out_trade_no" }, { status: 400 });
  }

  const svc = getServiceClient();

  const { data: existingPayment } = await svc
    .from("payments")
    .select("id, status, addendum_id")
    .eq("provider_payment_id", tradeNo)
    .maybeSingle();

  // 增项 PENDING 台账不可按 duplicate 吞单：放行至下方统一确认（幂等）。
  if (existingPayment && !(existingPayment as { addendum_id?: string | null }).addendum_id) {
    return new Response("success", { status: 200 });
  }

  const totalAmount = parseFloat(params.total_amount || '0');

  // 模块4：金额核对 + CAS 推进（已作废绝不复活）
  const { data: aliContract } = await svc
    .from("contracts")
    .select("id, fund_status, amount, demand_id, customer_id")
    .eq("id", outTradeNo)
    .maybeSingle();
  const aliC = aliContract as { fund_status?: string; amount?: number | null; demand_id?: string | null; customer_id?: string | null } | null;
  if (!aliC) return new Response("success", { status: 200 });

  // 全站重整第2B批：增项补款回调（out_trade_no 仍是合同号，靠台账 addendum_id 识别），
  // 在 HELD 早退前分流统一确认，不记通道费、不走主托管物化。
  const aliCandidate = await findAddendumPaymentCandidate(svc, {
    contractId: outTradeNo, providerPaymentId: tradeNo, paidAmountYuan: totalAmount,
  }).catch(() => null);
  if (aliCandidate?.addendum_id) {
    if (Math.abs(totalAmount - Number(aliCandidate.amount ?? 0)) > 0.01) {
      console.error(`[webhooks/alipay] addendum amount mismatch contract=${outTradeNo} paid=${totalAmount} ledger=${aliCandidate.amount}`);
      return new Response("success", { status: 200 });
    }
    try {
      const proxyAudit = await findProxyPayerForContract(svc, outTradeNo, aliCandidate.addendum_id).catch(() => null);
      await confirmAddendumPaid(svc, {
        addendumId: aliCandidate.addendum_id,
        paymentId: aliCandidate.id,
        channel: "alipay",
        providerPaymentId: tradeNo,
        paidAmountYuan: totalAmount,
        paidBy: proxyAudit?.paidBy ?? null,
        proxyPaid: !!proxyAudit,
      });
    } catch (e) {
      console.warn("[webhooks/alipay] addendum confirm failed:", e instanceof Error ? e.message : e);
    }
    return new Response("success", { status: 200 });
  }

  if (aliC.fund_status === "HELD") return new Response("success", { status: 200 });
  const expectedAli = Number(aliC.amount ?? 0) || 0;
  if (expectedAli > 0 && Math.abs(totalAmount - expectedAli) > 0.01) {
    console.error(`[webhooks/alipay] amount mismatch contract=${outTradeNo} paid=${totalAmount} expected=${expectedAli}`);
    return new Response("success", { status: 200 });
  }
  const { data: aliAdvanced } = await svc
    .from("contracts")
    .update({ fund_status: "HELD", updated_at: new Date().toISOString() })
    .eq("id", outTradeNo)
    .in("fund_status", ["PENDING", "PENDING_HELD"])
    .select("id");
  if (!aliAdvanced || (aliAdvanced as unknown[]).length === 0) {
    console.warn(`[webhooks/alipay] CAS lost for ${outTradeNo} (fund=${aliC.fund_status}), ack without resurrect`);
    return new Response("success", { status: 200 });
  }
  await writeSystemEvent(outTradeNo, "全款已到平台暂存，服务方干完活、您确认后才扣款放款，可以开始服务了。", svc);

  const { data: aliPendingUpdated } = await svc
    .from("payments")
    .update({ status: "SUCCEEDED", amount: totalAmount })
    .eq("provider_payment_id", tradeNo)
    .eq("status", "PENDING")
    .select("id");
  if (!aliPendingUpdated || (aliPendingUpdated as unknown[]).length === 0) {
    await svc.from("payments").insert({
      contract_id: outTradeNo,
      status: "SUCCEEDED",
      provider: "alipay",
      provider_payment_id: tradeNo,
      channel: "alipay",
      amount: totalAmount,
    });
  }
  if (aliC.demand_id) {
    try {
      const { refundPublishDepositOnHeld } = await import("@/lib/demand/publish-deposit");
      await refundPublishDepositOnHeld(svc, aliC.demand_id, aliC.customer_id ?? null);
    } catch { /* 不阻断托管 */ }
  }

  // P8 收款通道费记账（代通道收取，平台零垫付；失败不阻断托管主流程）。
  try {
    const { data: feeContract } = await svc
      .from("contracts")
      .select("provider_id")
      .eq("id", outTradeNo)
      .single();
    const pid = (feeContract as { provider_id?: string } | null)?.provider_id;
    if (pid) {
      const { getConfig } = await import("@/lib/platform/config");
      const { receiveChannelFee } = await import("@/lib/channel-fee");
      const cfg = await getConfig();
      const { fee, rate } = receiveChannelFee("alipay", totalAmount, cfg.fees.channelRates);
      if (fee > 0) {
        await svc.from("transactions").insert({
          user_id: pid,
          type: "CHANNEL_FEE",
          amount: -fee,
          balance_before: 0,
          balance_after: 0,
          description: `通道费: 合同 ${outTradeNo} 显示¥${totalAmount}×${(rate * 100).toFixed(1)}%代通道收取（实收托管¥${Math.round((totalAmount - fee) * 100) / 100}）`,
        });
      }
    }
  } catch (e) {
    console.warn("[webhooks/alipay] channel fee memo skipped:", e instanceof Error ? e.message : e);
  }

  // 方向3：回调落盘 split_records 台账（幂等更新）
  try {
    await svc.from("split_records").update({ status: "SUCCESS", settled_at: new Date().toISOString(), channel_response: params }).eq("out_order_no", tradeNo);
    await svc.from("split_records").update({ status: "SUCCESS", settled_at: new Date().toISOString(), channel_response: params }).eq("order_no", outTradeNo).eq("status", "PENDING");
  } catch {}

  const { data: contract } = await svc
    .from("contracts")
    .select("customer_id, provider_id")
    .eq("id", outTradeNo)
    .single();

  if (contract) {
    await svc.from("notifications").insert([
      {
        user_id: contract.customer_id,
        title: "支付成功",
        content: `订单 ${outTradeNo.slice(0, 8)}... 支付宝支付已完成，款项已到平台暂存`,
        type: "pay",
      },
      {
        user_id: contract.provider_id,
        title: "支付成功",
        content: `订单 ${outTradeNo.slice(0, 8)}... 客户已通过支付宝付款，请开始服务`,
        type: "pay",
      },
    ]);
  }

  await addContractEvent({
    contractId: outTradeNo,
    actorId: contract?.customer_id || "system",
    fromStatus: "PENDING_HELD",
    toStatus: "HELD",
    action: "pay",
    reason: `Alipay payment succeeded: ${tradeNo}`,
    metadata: JSON.stringify({ providerPaymentId: tradeNo, channel: "alipay" }),
  });

  await emitEvent({
    type: "order",
    id: outTradeNo,
    action: "pay",
    userId: "system",
    metadata: { fundStatus: "HELD", provider: "alipay" },
  });

  return new Response("success", { status: 200 });
}
