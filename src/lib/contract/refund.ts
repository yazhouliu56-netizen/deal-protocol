import { getServiceClient } from "@/lib/supabase-client"
import { refundEscrow } from "@/lib/payment/refund-service"
import { creditWalletAtomic } from "@/lib/wallet/wallet-atomic"

type Svc = ReturnType<typeof getServiceClient>

/**
 * 退款分配（整数分守恒版）：provider + customer ≤ 托管净额（SUCCEEDED − 已退占用）。
 * - 客户份额只走原路退款 refundEscrow（绝不进钱包余额）；
 * - 服务方份额走原子入账（幂等键防重放）；
 * - 平台留存 = 托管净额 − 两腿和（不另记账，台账以 payments/wallet_logs 为据）。
 * 调用方三处：dispute resolver 自动裁决、orders 取消、争议后结算。
 */
export async function createRefundTransactions(
  contractId: string,
  customerId: string,
  providerId: string,
  refund: { provider: number; customer: number },
  type: string = "REFUND",
  opts?: { sourceKey?: string },
): Promise<void> {
  const supabase: Svc = getServiceClient()
  const providerCents = Math.max(0, Math.round(Number(refund.provider ?? 0) * 100))
  const customerCents = Math.max(0, Math.round(Number(refund.customer ?? 0) * 100))
  const totalCents = providerCents + customerCents
  if (totalCents <= 0) return
  const sourceKey = opts?.sourceKey ?? `refund_tx:${contractId}:${type}:${providerCents}:${customerCents}`

  const { data: payRows } = await supabase
    .from("payments")
    .select("amount, status, provider_payment_id")
    .eq("contract_id", contractId)
    .in("status", ["SUCCEEDED", "REFUNDED", "PENDING"])
  const rows = (payRows ?? []) as Array<{ amount?: number | null; status?: string; provider_payment_id?: string | null }>
  const succeededCents = rows.filter((r) => r.status === "SUCCEEDED")
    .reduce((sum, r) => sum + Math.round(Number(r.amount ?? 0) * 100), 0)
  const reservedCents = rows.filter((r) =>
    r.status === "REFUNDED" ||
    (r.status === "PENDING" && /^(mock_refund_|refund_pending_)/.test(String(r.provider_payment_id ?? ""))),
  ).reduce((sum, r) => sum + Math.round(Number(r.amount ?? 0) * 100), 0)
  const escrowNetCents = succeededCents - reservedCents
  if (escrowNetCents <= 0) {
    throw new Error(`REFUND_NO_ESCROW: 合同 ${contractId} 无可分配托管净额`)
  }
  if (totalCents > escrowNetCents) {
    throw new Error(`REFUND_EXCEEDS_ESCROW: 分配 ¥${totalCents / 100} 超托管净额 ¥${escrowNetCents / 100}`)
  }

  if (customerCents > 0) {
    const res = await refundEscrow({
      contractId,
      amountYuan: customerCents / 100,
      reason: type,
      sourceKey: `${sourceKey}:customer`,
    })
    if (!res.ok && !res.skipped) {
      throw new Error(`REFUND_CUSTOMER_FAILED: ${res.error ?? res.refundRef ?? "unknown"}`)
    }
  }

  if (providerCents > 0) {
    const credited = await creditWalletAtomic(supabase, providerId, providerCents, {
      type,
      orderId: contractId,
      description: `${type === "REFUND" ? "取消服务费" : "争议服务费"}: 合同 ${contractId} 得¥${providerCents / 100}（${sourceKey}）`,
      idempotencyKey: `${sourceKey}:provider`,
    })
    if (credited) {
      await supabase.from("transactions").insert({
        user_id: providerId,
        type,
        amount: providerCents / 100,
        balance_before: 0,
        balance_after: 0,
        description: `${type === "REFUND" ? "取消服务费" : "争议服务费"}: 合同 ${contractId} 得¥${providerCents / 100}`,
      }).then(() => {}, () => {})
    }
  }
}
