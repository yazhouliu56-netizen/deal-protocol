import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-client";
import {
  getPaymentRegistry,
} from "@/adapters/payment/registry";
import { addContractEvent } from "@/lib/contract/events";
import { writeSystemEvent } from "@/lib/chat/system-event";
import { emitEvent } from "@/lib/event-bus";
import { confirmAddendumPaid, findAddendumPaymentCandidate } from "@/lib/contract/addendums";
import { findProxyPayerForContract } from "@/lib/household/proxy-pay";

function parseWechatXml(xml: string): Record<string, string> {
  const result: Record<string, string> = {};
  // 叶子标签匹配（根 <xml> 无直接文本自然跳过）；旧正则会被根标签跨字段吞掉首个 CDATA。
  const regex = /<(\w+)>(?:<!\[CDATA\[(.*?)\]\]>|([^<]+))<\/\1>/g;
  let match;
  while ((match = regex.exec(xml)) !== null) {
    const key = match[1];
    if (key === "xml") continue;
    result[key] = (match[2] ?? match[3] ?? "").trim();
  }
  return result;
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  const params = parseWechatXml(rawBody);

  // P1-5 改道：验签经 PaymentRegistry 沙盒变体通道（MD5 + 占位放行守恒）
  const verified = await getPaymentRegistry().get("wechat", "sandbox").verifyWebhook({ params });
  if (!verified.success) {
    return new NextResponse(
      `<xml><return_code><![CDATA[FAIL]]></return_code><return_msg><![CDATA[signature verification failed]]></return_msg></xml>`,
      { status: 200, headers: { "Content-Type": "application/xml" } },
    );
  }

  if (params.result_code !== "SUCCESS") {
    // 方向3：失败回调同步台账（幂等，不阻断主流程）
    try {
      const failSvc = getServiceClient();
      await failSvc.from("split_records").update({ status: "FAILED", channel_response: params, error_code: params.err_code, error_msg: params.err_code_des }).eq("out_order_no", params.out_trade_no ?? "");
    } catch {}
    return new NextResponse(
      `<xml><return_code><![CDATA[SUCCESS]]></return_code><return_msg><![CDATA[ok]]></return_msg></xml>`,
      { status: 200, headers: { "Content-Type": "application/xml" } },
    );
  }

  const contractId = params.out_trade_no;
  const transactionId = params.transaction_id;

  if (!contractId || !transactionId) {
    return new NextResponse(
      `<xml><return_code><![CDATA[FAIL]]></return_code><return_msg><![CDATA[missing out_trade_no or transaction_id]]></return_msg></xml>`,
      { status: 200, headers: { "Content-Type": "application/xml" } },
    );
  }

  const svc = getServiceClient();

  const { data: existingPayment } = await svc
    .from("payments")
    .select("id, status, addendum_id")
    .eq("provider_payment_id", transactionId)
    .maybeSingle();

  // 增项 PENDING 台账不可按 duplicate 吞单：放行至下方统一确认（幂等）。
  if (existingPayment && !(existingPayment as { addendum_id?: string | null }).addendum_id) {
    return new NextResponse(
      `<xml><return_code><![CDATA[SUCCESS]]></return_code></xml>`,
      { status: 200, headers: { "Content-Type": "application/xml" } },
    );
  }

  const { data: contract } = await svc
    .from("contracts")
    .select("id, fund_status, customer_id, provider_id, amount")
    .eq("id", contractId)
    .single();

  if (!contract) {
    return new NextResponse(
      `<xml><return_code><![CDATA[FAIL]]></return_code><return_msg><![CDATA[contract not found]]></return_msg></xml>`,
      { status: 200, headers: { "Content-Type": "application/xml" } },
    );
  }

  // 全站重整第2B批：增项补款回调（out_trade_no 仍是合同号，靠台账 addendum_id 识别），
  // 在金额主校验/CAS 推进前分流统一确认，不记通道费。
  const wxPaidYuan = Number(params.total_fee ?? 0) / 100;
  const wxCandidate = await findAddendumPaymentCandidate(svc, {
    contractId, providerPaymentId: transactionId, paidAmountYuan: wxPaidYuan,
  }).catch(() => null);
  if (wxCandidate?.addendum_id) {
    const wxAck = () => new NextResponse(
      `<xml><return_code><![CDATA[SUCCESS]]></return_code></xml>`,
      { status: 200, headers: { "Content-Type": "application/xml" } },
    );
    if (Math.abs(wxPaidYuan - Number(wxCandidate.amount ?? 0)) > 0.01) {
      console.error(`[webhooks/wechat] addendum amount mismatch contract=${contractId} paid=${wxPaidYuan} ledger=${wxCandidate.amount}`);
      return wxAck();
    }
    try {
      const proxyAudit = await findProxyPayerForContract(svc, contractId, wxCandidate.addendum_id).catch(() => null);
      await confirmAddendumPaid(svc, {
        addendumId: wxCandidate.addendum_id,
        paymentId: wxCandidate.id,
        channel: "wechat",
        providerPaymentId: transactionId,
        paidAmountYuan: wxPaidYuan,
        paidBy: proxyAudit?.paidBy ?? null,
        proxyPaid: !!proxyAudit,
      });
    } catch (e) {
      console.warn("[webhooks/wechat] addendum confirm failed:", e instanceof Error ? e.message : e);
    }
    return wxAck();
  }

  // 模块4：金额核对 + CAS 推进（已作废绝不复活）
  const wxExpected = Number((contract as { amount?: number | null }).amount ?? 0) || 0;
  if (wxExpected > 0 && Math.abs(wxPaidYuan - wxExpected) > 0.01) {
    console.error(`[webhooks/wechat] amount mismatch contract=${contractId} paid=${wxPaidYuan} expected=${wxExpected}`);
    return new NextResponse(
      `<xml><return_code><![CDATA[SUCCESS]]></return_code></xml>`,
      { status: 200, headers: { "Content-Type": "application/xml" } },
    );
  }
  const { data: wxAdvanced } = await svc
    .from("contracts")
    .update({ fund_status: "HELD", updated_at: new Date().toISOString() })
    .eq("id", contractId)
    .in("fund_status", ["PENDING", "PENDING_HELD"])
    .select("id");
  if (!wxAdvanced || (wxAdvanced as unknown[]).length === 0) {
    console.warn(`[webhooks/wechat] CAS lost for ${contractId} (fund=${contract.fund_status}), ack without resurrect`);
    return new NextResponse(
      `<xml><return_code><![CDATA[SUCCESS]]></return_code></xml>`,
      { status: 200, headers: { "Content-Type": "application/xml" } },
    );
  }
  await writeSystemEvent(contractId, "全款已到平台暂存，服务方干完活、您确认后才扣款放款，可以开始服务了。", svc);

  const { data: wxPendingUpdated } = await svc
    .from("payments")
    .update({ status: "SUCCEEDED", amount: wxPaidYuan })
    .eq("provider_payment_id", transactionId)
    .eq("status", "PENDING")
    .select("id");
  if (!wxPendingUpdated || (wxPendingUpdated as unknown[]).length === 0) {
    await svc.from("payments").insert({
      contract_id: contractId,
      status: "SUCCEEDED",
      provider: "wechat",
      provider_payment_id: transactionId,
      channel: "wechat",
      amount: wxPaidYuan,
    });
  }
  try {
    const { data: wxContract2 } = await svc.from("contracts").select("demand_id, customer_id").eq("id", contractId).maybeSingle();
    const wxDem = wxContract2 as { demand_id?: string | null; customer_id?: string | null } | null;
    if (wxDem?.demand_id) {
      const { refundPublishDepositOnHeld } = await import("@/lib/demand/publish-deposit");
      await refundPublishDepositOnHeld(svc, wxDem.demand_id, wxDem.customer_id ?? null);
    }
  } catch { /* 不阻断托管 */ }

  // P8 收款通道费记账（代通道收取，平台零垫付；失败不阻断托管主流程）。
  try {
    const { getConfig } = await import("@/lib/platform/config");
    const { receiveChannelFee } = await import("@/lib/channel-fee");
    const cfg = await getConfig();
    const shown = Number(params.total_fee ?? 0) / 100;
    const { fee, rate } = receiveChannelFee("wechat", shown, cfg.fees.channelRates);
    if (fee > 0) {
      await svc.from("transactions").insert({
        user_id: contract.provider_id,
        type: "CHANNEL_FEE",
        amount: -fee,
        balance_before: 0,
        balance_after: 0,
        description: `通道费: 合同 ${contractId} 显示¥${shown}×${(rate * 100).toFixed(1)}%代通道收取（实收托管¥${Math.round((shown - fee) * 100) / 100}）`,
      });
    }
  } catch (e) {
    console.warn("[webhooks/wechat] channel fee memo skipped:", e instanceof Error ? e.message : e);
  }

  // 方向3：回调落盘 split_records 台账（幂等更新，兼容 order_no/out_order_no 双键）
  try {
    await svc.from("split_records").update({ status: "SUCCESS", settled_at: new Date().toISOString(), channel_response: params }).eq("out_order_no", transactionId);
    await svc.from("split_records").update({ status: "SUCCESS", settled_at: new Date().toISOString(), channel_response: params }).eq("order_no", contractId).eq("status", "PENDING");
  } catch {}

  await svc.from("notifications").insert([
    {
      user_id: contract.customer_id,
      title: "支付成功",
      content: `订单 ${contractId.slice(0, 8)}... 微信支付已完成，款项已到平台暂存`,
      type: "pay",
    },
    {
      user_id: contract.provider_id,
      title: "支付成功",
      content: `订单 ${contractId.slice(0, 8)}... 客户已通过微信付款，请开始服务`,
      type: "pay",
    },
  ]);

  await addContractEvent({
    contractId,
    actorId: contract.customer_id,
    fromStatus: contract.fund_status,
    toStatus: "HELD",
    action: "pay",
    reason: `WeChat Pay succeeded: ${transactionId}`,
    metadata: JSON.stringify({ providerPaymentId: transactionId }),
  });

  await emitEvent({
    type: "order",
    id: contractId,
    action: "pay",
    userId: "system",
    metadata: { fundStatus: "HELD", provider: "wechat" },
  });

  return new NextResponse(
    `<xml><return_code><![CDATA[SUCCESS]]></return_code></xml>`,
    { status: 200, headers: { "Content-Type": "application/xml" } },
  );
}
