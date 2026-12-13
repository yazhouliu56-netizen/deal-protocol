import { getServiceClient } from "@/lib/supabase-client";
import { getPaymentRegistry } from "@/adapters/payment/registry";

/**
 * 模块4 统一退款服务：取消退款 / 争议和解 / 仲裁退款共用。
 * - 找到该合同最近一笔 SUCCEEDED 付款行，按其渠道调适配器 refund()；
 * - mock 通道生成真实退款流水号；
 * - 无成功付款行（未托管）→ skipped 不落账（义务解除不是现金退款）；
 * - 无论结果都落一条 payments 退款行（REFUNDED/FAILED + 退款单号），供买家账单对账。
 */
export interface RefundEscrowResult {
  ok: boolean;
  skipped?: boolean;
  refundRef: string | null;
  channel: string | null;
  amountYuan: number;
}

export async function refundEscrow(opts: {
  contractId: string;
  amountYuan: number;
  reason?: string;
}): Promise<RefundEscrowResult> {
  const amountYuan = Math.round(opts.amountYuan * 100) / 100;
  if (!(amountYuan > 0)) return { ok: true, skipped: true, refundRef: null, channel: null, amountYuan: 0 };
  const svc = getServiceClient();

  const { data: payRow } = await svc
    .from("payments")
    .select("id, channel, provider, provider_payment_id, amount")
    .eq("contract_id", opts.contractId)
    .eq("status", "SUCCEEDED")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const pay = payRow as { channel?: string | null; provider?: string | null; provider_payment_id?: string | null } | null;
  if (!pay) {
    return { ok: true, skipped: true, refundRef: null, channel: null, amountYuan };
  }
  const channel = (pay.channel || pay.provider || "mock").toLowerCase();

  let refundRef: string | null = null;
  let ok = false;
  if (channel === "mock") {
    refundRef = `mock_refund_${crypto.randomUUID()}`;
    ok = true;
  } else {
    try {
      const provider = getPaymentRegistry().get(channel);
      const lockedProviderId = pay.provider_payment_id ?? "";
      const result = lockedProviderId
        ? await provider.refund({ providerPaymentId: lockedProviderId, amount: amountYuan }).catch(() => null)
        : null;
      if (result?.success) {
        refundRef = result.refundId ?? `refund_${lockedProviderId}`;
        ok = true;
      } else {
        refundRef = result?.refundId ?? null;
        ok = false;
      }
    } catch {
      ok = false;
    }
  }

  await svc
    .from("payments")
    .insert({
      contract_id: opts.contractId,
      channel,
      amount: amountYuan,
      status: ok ? "REFUNDED" : "FAILED",
      provider: channel,
      provider_payment_id: refundRef ?? `refund_failed_${crypto.randomUUID()}`,
    })
    .then(() => {}, () => {});

  return { ok, refundRef, channel, amountYuan };
}
