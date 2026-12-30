import { NextResponse } from "next/server"
import { withAuth } from "@/lib/api-auth"
import { getServiceClient } from "@/lib/supabase-client"

import { isAdminProfile } from "@/lib/role";
import { creditWalletAtomic } from "@/lib/wallet/wallet-atomic";
export const POST = withAuth(async (req, user) => {
  const svc = getServiceClient()

  const { data: profile } = await svc
    .from("profiles")
    .select("role, roles")
    .eq("id", user.id)
    .single()

  if (!isAdminProfile(profile)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }

  const { requestId, action, payoutRef, payoutRemark, rejectReason } = await req.json()
  if (!requestId || !["approve", "reject"].includes(action)) {
    return NextResponse.json({ error: "Invalid parameters" }, { status: 400 })
  }
  // 模块7：驳回必须填写具体理由（用户端钱包时间线据此展示，防无理由驳回）
  const reasonText = typeof rejectReason === "string" ? rejectReason.trim().slice(0, 300) : ""
  if (action === "reject" && !reasonText) {
    return NextResponse.json({ error: "驳回提现时必须填写驳回理由" }, { status: 400 })
  }
  const refText = typeof payoutRef === "string" ? payoutRef.trim().slice(0, 80) : ""
  const remarkText = typeof payoutRemark === "string" ? payoutRemark.trim().slice(0, 200) : ""
  if (action === "approve" && !refText) {
    return NextResponse.json({ error: "批准提现时必须填写打款流水号" }, { status: 400 })
  }

  const { data: withdrawal, error: fetchErr } = await svc
    .from("withdrawal_requests")
    .select("*")
    .eq("id", requestId)
    .single()

  if (fetchErr || !withdrawal) {
    return NextResponse.json(
      { error: "Request not found or already processed" },
      { status: 404 },
    )
  }

  // CAS 抢占：仅 pending 行可被裁决，0 行 = 并发已处理（409，绝不重记费用/重退冻结款）。
  const claimPatch = action === "approve"
    ? {
        status: "approved",
        updated_at: new Date().toISOString(),
        payout_ref: refText,
        payout_remark: remarkText || null,
        decided_at: new Date().toISOString(),
        decided_by: user.id,
      }
    : {
        status: "rejected",
        updated_at: new Date().toISOString(),
        reject_reason: reasonText,
        decided_at: new Date().toISOString(),
        decided_by: user.id,
      }
  const { data: claimed, error: claimErr } = await svc
    .from("withdrawal_requests")
    .update(claimPatch)
    .eq("id", requestId)
    .eq("status", "pending")
    .select("id")
  if (claimErr) {
    return NextResponse.json({ error: claimErr.message }, { status: 500 })
  }
  if (!claimed || (claimed as unknown[]).length === 0) {
    return NextResponse.json({ error: "Request already processed" }, { status: 409 })
  }

  if (action === "approve") {

    // P8 提现通道费（从到账扣，微信提现同逻辑；服务端重算，不信任客户端）。
    let feeDesc = ""
    try {
      const { getConfig } = await import("@/lib/platform/config")
      const { withdrawFee } = await import("@/lib/channel-fee")
      const cfg = await getConfig()
      const gross = Number(withdrawal.amount) || 0
      const r = withdrawFee(
        String(withdrawal.channel ?? "ALIPAY").toUpperCase(),
        gross,
        cfg.fees.channelRates?.alipay ?? 0,
        cfg.fees.withdrawBankFlat ?? 2,
      )
      if (r.fee > 0) {
        // 模块7：手续费记入现行 wallet_logs 账本（不再丢进遗留 transactions 表）
        const { error: feeError } = await svc.from("wallet_logs").insert({
          provider_id: withdrawal.provider_id,
          type: "withdrawal_fee",
          amount: -r.fee,
          description: `提现通道费: 单 ${requestId} 提现¥${gross}，${r.desc}，实付¥${r.net}`,
          idempotency_key: `withdraw_fee:${requestId}`,
        })
        if (feeError) throw feeError
        feeDesc = `，通道费¥${r.fee}（${r.desc}），实付¥${r.net}`
      }
    } catch (e) {
      console.warn("[withdraw/review] fee posting skipped:", e instanceof Error ? e.message : e)
    }

    await svc.from("wallet_logs").insert({
      provider_id: withdrawal.provider_id,
      amount: 0,
      type: "withdrawal_payout",
      description: `Withdrawal request ${requestId} cleared and successfully paid out via ${withdrawal.channel}${feeDesc}，打款流水号 ${refText}`,
      idempotency_key: `withdraw_payout:${requestId}`,
    })

    // 模块7 全链通知：批准后通知服务方并附流水号（深链钱包页）
    await svc.from("notifications").insert({
      user_id: withdrawal.provider_id,
      title: "提现已打款",
      content: `您的提现 ¥${Number(withdrawal.amount).toFixed(2)} 已打款${refText ? `（流水号 ${refText}）` : ""}${remarkText ? `：${remarkText}` : ""}${feeDesc}。可在钱包时间线查看进度。`,
      type: "finance",
      link_url: "/workspace/wallet",
      metadata: { category: "order", withdrawalId: requestId },
    }).then(() => {}, () => {})

    return NextResponse.json({ success: true, message: "Cleared successfully." })
  }

  if (action === "reject") {
    // 冻结款回滚走原子入账（幂等键防双退）；CAS 已抢占，本路仅执行一次。
    const refundCents = Math.round(Number(withdrawal.amount) * 100)
    let rolledBack = false
    try {
      rolledBack = await creditWalletAtomic(svc, withdrawal.provider_id, refundCents, {
        type: "withdrawal_refund",
        description: `Withdrawal request ${requestId} rejected. Frozen funds refunded back to balance. Reason: ${reasonText}`,
        idempotencyKey: `withdraw_reject:${requestId}`,
      })
    } catch (e) {
      return NextResponse.json(
        { error: `驳回已生效但冻结款回滚失败，请人工对账（幂等键 withdraw_reject:${requestId}）：${e instanceof Error ? e.message : String(e)}` },
        { status: 500 },
      )
    }
    if (!rolledBack) {
      return NextResponse.json(
        { error: `驳回回滚未入账（幂等键 withdraw_reject:${requestId} 已存在或金额非法），请人工对账` },
        { status: 500 },
      )
    }

    // 模块7 全链通知：驳回通知服务方并附具体理由（深链钱包页）
    await svc.from("notifications").insert({
      user_id: withdrawal.provider_id,
      title: "提现申请被驳回",
      content: `您的提现 ¥${Number(withdrawal.amount).toFixed(2)} 被驳回：${reasonText}。冻结金额已全额退回钱包余额。`,
      type: "finance",
      link_url: "/workspace/wallet",
      metadata: { category: "order", withdrawalId: requestId },
    }).then(() => {}, () => {})

    return NextResponse.json({ success: true, message: "Rejected and funds safely returned." })
  }

  return NextResponse.json({ error: "Unhandled action" }, { status: 400 })
})
