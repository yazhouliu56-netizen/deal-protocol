import { NextResponse } from "next/server"
import Stripe from "stripe"
import { getServiceClient } from "@/lib/supabase-client"
import { addContractEvent } from "@/lib/contract/events";
import { writeSystemEvent } from "@/lib/chat/system-event";
import { emitEvent } from "@/lib/event-bus"
import { confirmAddendumPaid, findAddendumPaymentCandidate } from "@/lib/contract/addendums"
import { findProxyPayerForContract } from "@/lib/household/proxy-pay"

function getStripe(): Stripe {
  const key = process.env.STRIPE_SECRET_KEY
  if (!key) throw new Error("STRIPE_SECRET_KEY is not set")
  return new Stripe(key, { apiVersion: "2026-06-24.dahlia" })
}

async function getContractId(
  metadata: Stripe.Metadata,
): Promise<string | null> {
  return metadata.contract_id ?? metadata.contractId ?? null
}

async function handlePaymentSuccess(
  intent: Stripe.PaymentIntent,
  svc: ReturnType<typeof getServiceClient>,
) {
  const contractId = await getContractId(intent.metadata)
  if (!contractId) return

  const { data: contract } = await svc
    .from("contracts")
    .select("id, fund_status, customer_id, provider_id, amount, demand_id")
    .eq("id", contractId)
    .single()

  if (!contract) return

  // 全站重整第2B批：增项补款（metadata.addendum_id 或台账反查命中）必须在 HELD 早退前分流，
  // 与 mock 路径共用 confirmAddendumPaid 原子确认，金额以增项单为准，不记通道费。
  const stripePaidYuan = intent.amount / 100
  const stripeMetaAddendumId = intent.metadata?.addendum_id ?? intent.metadata?.addendumId ?? null
  const stripeCandidate = await findAddendumPaymentCandidate(svc, {
    contractId, providerPaymentId: intent.id, paidAmountYuan: stripePaidYuan,
  }).catch(() => null)
  const stripeAddendumId = stripeCandidate?.addendum_id ?? stripeMetaAddendumId
  if (stripeAddendumId) {
    if (stripeCandidate && Math.abs(stripePaidYuan - Number(stripeCandidate.amount ?? 0)) > 0.01) {
      console.error(`[webhooks/stripe] addendum amount mismatch contract=${contractId} paid=${stripePaidYuan} ledger=${stripeCandidate.amount}`)
      return
    }
    try {
      const proxyAudit = await findProxyPayerForContract(svc, contractId, stripeAddendumId).catch(() => null)
      await confirmAddendumPaid(svc, {
        addendumId: stripeAddendumId,
        paymentId: stripeCandidate?.id ?? null,
        channel: "stripe",
        providerPaymentId: intent.id,
        paidAmountYuan: stripePaidYuan,
        paidBy: proxyAudit?.paidBy ?? null,
        proxyPaid: !!proxyAudit,
      })
    } catch (e) {
      console.warn("[webhooks/stripe] addendum confirm failed:", e instanceof Error ? e.message : e)
    }
    return
  }

  if (contract.fund_status === "HELD") return

  // 模块4：金额严格等于合同价 + CAS 推进（已作废合同绝不复活）
  const paidYuan = intent.amount / 100
  const expectedYuan = Number((contract as { amount?: number | null }).amount ?? 0) || 0
  if (expectedYuan > 0 && Math.abs(paidYuan - expectedYuan) > 0.01) {
    console.error(`[webhooks/stripe] amount mismatch contract=${contractId} paid=${paidYuan} expected=${expectedYuan}`)
    return
  }
  const { data: advanced } = await svc
    .from("contracts")
    .update({ fund_status: "HELD", updated_at: new Date().toISOString() })
    .eq("id", contractId)
    .in("fund_status", ["PENDING", "PENDING_HELD"])
    .select("id")
  if (!advanced || (advanced as unknown[]).length === 0) {
    console.warn(`[webhooks/stripe] CAS lost for ${contractId} (fund=${contract.fund_status}), ack without resurrect`)
    return
  }
  await writeSystemEvent(contractId, "全款已到平台暂存，服务方干完活、您确认后才扣款放款，可以开始服务了。", svc);

  // 最初 PENDING 台账原子置成功（无预建行才补插，唯一索引防双写）
  const { data: pendingUpdated } = await svc
    .from("payments")
    .update({ status: "SUCCEEDED", amount: paidYuan })
    .eq("provider_payment_id", intent.id)
    .eq("status", "PENDING")
    .select("id")
  if (!pendingUpdated || (pendingUpdated as unknown[]).length === 0) {
    await svc.from("payments").insert({
      contract_id: contractId,
      channel: "stripe",
      status: "SUCCEEDED",
      provider: "stripe",
      provider_payment_id: intent.id,
      amount: paidYuan,
    })
  }

  // 模块4：¥1 诚意金托管成交退回
  try {
    const demId = (contract as { demand_id?: string | null }).demand_id
    if (demId) {
      const { refundPublishDepositOnHeld } = await import("@/lib/demand/publish-deposit")
      await refundPublishDepositOnHeld(svc, demId, (contract as { customer_id?: string | null }).customer_id ?? null)
    }
  } catch { /* 不阻断托管 */ }

  // P8 收款通道费记账（代通道收取，平台零垫付；失败不阻断托管主流程）。
  try {
    const { getConfig } = await import("@/lib/platform/config");
    const { receiveChannelFee } = await import("@/lib/channel-fee");
    const cfg = await getConfig();
    const shown = intent.amount / 100;
    const { fee, rate } = receiveChannelFee("stripe", shown, cfg.fees.channelRates);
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
    console.warn("[webhooks/stripe] channel fee memo skipped:", e instanceof Error ? e.message : e);
  }

  await svc.from("notifications").insert([
    {
      user_id: contract.customer_id,
      title: "支付成功",
      content: `订单 ${contractId.slice(0, 8)}... 支付已完成，款项已到平台暂存`,
      type: "pay",
    },
    {
      user_id: contract.provider_id,
      title: "支付成功",
      content: `订单 ${contractId.slice(0, 8)}... 客户已付款，请开始服务`,
      type: "pay",
    },
  ])

  await addContractEvent({
    contractId,
    actorId: contract.customer_id,
    fromStatus: contract.fund_status,
    toStatus: "HELD",
    action: "pay",
    reason: `Stripe payment succeeded: ${intent.id}`,
    metadata: JSON.stringify({ providerPaymentId: intent.id }),
  })

  await emitEvent({
    type: "order",
    id: contractId,
    action: "pay",
    userId: "system",
    metadata: { fundStatus: "HELD", provider: "stripe" },
  })
}

async function handlePaymentFailed(
  intent: Stripe.PaymentIntent,
  svc: ReturnType<typeof getServiceClient>,
) {
  const contractId = await getContractId(intent.metadata)
  if (!contractId) return

  const failedAddendumId = intent.metadata?.addendum_id ?? intent.metadata?.addendumId ?? null
  await svc.from("payments").insert({
    contract_id: contractId,
    status: "FAILED",
    provider: "stripe",
    provider_payment_id: intent.id,
    amount: intent.amount / 100,
    ...(failedAddendumId ? { addendum_id: failedAddendumId } : {}),
  })

  await svc.from("notifications").insert({
    user_id: intent.metadata?.payerId ?? intent.metadata?.customer_id ?? "system",
    title: "支付失败",
    content: `订单 ${contractId.slice(0, 8)}... 支付未成功，请重试`,
    type: "pay",
  })
}

export async function POST(request: Request) {
  const rawBody = await request.text()
  const signature = request.headers.get("stripe-signature")

  if (!signature) {
    return NextResponse.json({ error: "Missing stripe-signature header" }, { status: 400 })
  }

  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET
  if (!webhookSecret) {
    return NextResponse.json({ error: "STRIPE_WEBHOOK_SECRET not configured" }, { status: 400 })
  }

  const stripe = getStripe()
  let event: Stripe.Event
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret)
  } catch {
    return NextResponse.json({ error: "Signature verification failed" }, { status: 400 })
  }

  const svc = getServiceClient()
  const intent = event.data.object as Stripe.PaymentIntent

  const { data: existingPayment } = await svc
    .from("payments")
    .select("id, status, addendum_id")
    .eq("provider_payment_id", intent.id)
    .maybeSingle()

  // 增项 PENDING 台账先行存在时不可按 duplicate 吞单：放行至 handlePaymentSuccess 走统一确认（幂等）。
  if (existingPayment && !(existingPayment as { addendum_id?: string | null }).addendum_id) {
    return NextResponse.json({ received: true, duplicate: true })
  }

  try {
    switch (event.type) {
      case "payment_intent.succeeded":
        await handlePaymentSuccess(intent, svc)
        break
      case "payment_intent.payment_failed":
        await handlePaymentFailed(intent, svc)
        break
    }
  } catch (err) {
    console.warn(`Stripe webhook handler error for ${event.type}:`, err)
    return NextResponse.json({ error: "Internal handler error" }, { status: 500 })
  }

  return NextResponse.json({ received: true })
}
