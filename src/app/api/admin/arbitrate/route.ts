import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api-auth"
import { getServiceClient } from "@/lib/supabase-client"

import { isAdminProfile } from "@/lib/role";
export const POST = withAuth(async (req, user) => {
  const svc = getServiceClient()

  const { data: profile } = await svc
    .from("profiles")
    .select("role, roles")
    .eq("id", user.id)
    .single()

  if (!isAdminProfile(profile)) {
    return NextResponse.json({ error: "Forbidden: Admin access required" }, { status: 403 })
  }

  const body = await req.json()
  const { orderId, action, disputeId, refundPct } = body as {
    orderId?: string; action?: string; disputeId?: string; refundPct?: unknown;
  }

  // 13A 新路径：disputes 新表（合同域）优先——按退款比例原子结算（与和解接受共用助手）。
  if (disputeId) {
    if (!["refund", "force_settle"].includes(action ?? "")) {
      return NextResponse.json({ error: "Invalid parameters" }, { status: 400 })
    }
    const { settleDisputeByRatio } = await import("@/lib/dispute/proposal-settle")
    const ratio =
      action === "refund"
        ? (typeof refundPct === "number" ? refundPct : 100)
        : (typeof refundPct === "number" ? refundPct : 0)
    try {
      const settled = await settleDisputeByRatio(svc, disputeId, ratio, {
        source: "admin",
        resolutionNote: action === "refund" ? "平台裁决：全额退款需求方" : "平台裁决：资金结算至服务方",
      })
      return NextResponse.json({ success: true, message: "Arbitration settled via disputes (contract domain).", ...settled })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return NextResponse.json({ error: msg }, { status: msg.includes("ALREADY") ? 409 : 500 })
    }
  }

  if (!orderId || !["refund", "force_settle"].includes(action ?? "")) {
    return NextResponse.json({ error: "Invalid parameters" }, { status: 400 })
  }

  const { data: demand, error: demandError } = await svc
    .from("demands")
    .select("id, title, price, status, client_id, matched_provider_id")
    .eq("id", orderId)
    .single()

  if (demandError || !demand) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 })
  }

  if (action === "refund") {
    const { error: updateError } = await svc
      .from("demands")
      .update({ status: "refunded" })
      .eq("id", orderId)

    if (updateError) {
      return NextResponse.json({ error: "Failed to refund order" }, { status: 500 })
    }

    await svc
      .from("order_disputes")
      .update({ status: "refunded" })
      .eq("order_id", orderId)

    return NextResponse.json({ success: true, message: "Arbitration: Escrow fully refunded to customer." })
  }

  if (action === "force_settle") {
    if (!demand.matched_provider_id) {
      return NextResponse.json({ error: "No provider assigned to this order" }, { status: 400 })
    }

    const totalAmount = demand.price ?? 0
    // P9 上线免费政策：仲裁放款零佣金（sunset 翻转改 commissionRate，此处不再硬编码 10%）。
    const platformFee = 0
    const providerNet = Math.round((totalAmount - platformFee) * 100) / 100

    const { error: orderUpdateErr } = await svc
      .from("demands")
      .update({ status: "settled" })
      .eq("id", orderId)

    if (orderUpdateErr) {
      return NextResponse.json({ error: "Failed to settle order" }, { status: 500 })
    }

    await svc
      .from("order_disputes")
      .update({ status: "force_settled" })
      .eq("order_id", orderId)

    // P1/P2 跨模型互斥锁：孪生合同侧已记过账 → 回滚并拒绝，防止仲裁与自动释放双付。
    const { data: siblings } = await svc
      .from("contracts")
      .select("id")
      .eq("demand_id", orderId)
    const siblingIds = ((siblings ?? []) as { id: string }[]).map((c) => c.id)
    if (siblingIds.length > 0) {
      const { data: paid } = await svc
        .from("wallet_logs")
        .select("id")
        .in("order_id", siblingIds)
        .in("type", ["satisfaction_payout", "CHECKPOINT_RELEASE", "checkpoint_release"])
        .gt("amount", 0)
        .limit(1)
      if (paid && paid.length > 0) {
        await svc.from("demands").update({ status: "completed" }).eq("id", orderId)
        await svc.from("order_disputes").update({ status: "pending" }).eq("order_id", orderId)
        return NextResponse.json({ error: "ORDER_ALREADY_SETTLED_VIA_CONTRACT, rolled back" }, { status: 409 })
      }
    }

    const { data: wallet } = await svc
      .from("provider_wallets")
      .select("balance")
      .eq("provider_id", demand.matched_provider_id)
      .single()

    // R11-3 根本解决：缺行自愈建零行（旧回滚分支仅保留给真实写入失败）。
    let walletBalance = Number((wallet as { balance?: number } | null)?.balance ?? 0)
    if (!wallet) {
      const { error: ensureError } = await svc
        .from("provider_wallets")
        .insert({ provider_id: demand.matched_provider_id, balance: 0 })
      if (ensureError) {
        await svc.from("demands").update({ status: "completed" }).eq("id", orderId)
        await svc.from("order_disputes").update({ status: "pending" }).eq("order_id", orderId)
        return NextResponse.json({ error: "Provider wallet init failed, rolled back" }, { status: 500 })
      }
      walletBalance = 0
    }

    const newBalance = Math.round((walletBalance + providerNet) * 100) / 100

    const { error: walletUpdateErr } = await svc
      .from("provider_wallets")
      .update({ balance: newBalance, updated_at: new Date().toISOString() })
      .eq("provider_id", demand.matched_provider_id)

    if (walletUpdateErr) {
      await svc.from("demands").update({ status: "completed" }).eq("id", orderId)
      await svc.from("order_disputes").update({ status: "pending" }).eq("order_id", orderId)
      return NextResponse.json({ error: "Wallet update failed, transaction rolled back" }, { status: 500 })
    }

    const logs = [
      {
        provider_id: demand.matched_provider_id,
        amount: providerNet,
        type: "payout",
        order_id: orderId,
        description: `Arbitration force payout for order ${orderId}`,
      },
      // P9 记账统一：罚没/佣金零时不写负向行（有值时 type=quality_forfeit，见 satisfaction 批量）。
    ]

    await svc.from("wallet_logs").insert(logs)

    return NextResponse.json({ success: true, message: "Arbitration: Funds split and transferred to provider wallet." })
  }

  return NextResponse.json({ error: "Unhandled operation" }, { status: 400 })
})
