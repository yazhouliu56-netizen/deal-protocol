import { createHash } from "node:crypto";
import { getServiceClient } from "@/lib/supabase-client";
import { getPaymentRegistry } from "@/adapters/payment/registry";

/**
 * 模块4 统一退款服务（加固版）：取消退款 / 争议和解 / 仲裁退款共用。
 * - 先落 PENDING 占位行（确定性幂等号命中既有 (channel, provider_payment_id) 部分唯一索引）；
 * - 累计校验：已退(REFUNDED+PENDING) + 本次 ≤ 实收(SUCCEEDED)，超退直接拒绝；
 * - 通道退款后回写 REFUNDED/FAILED（失败抛错，绝不静默吞）；mock 号由 sourceKey 确定性派生。
 * - 无成功付款行（未托管）→ skipped 不落账。
 */
export interface RefundEscrowResult {
  ok: boolean;
  skipped?: boolean;
  idempotent?: boolean;
  error?: string;
  refundRef: string | null;
  channel: string | null;
  amountYuan: number;
}

function hashKey(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 32);
}

export async function refundEscrow(opts: {
  contractId: string;
  amountYuan: number;
  reason?: string;
  /** 确定性幂等键（同笔退款重试必传同一键）；缺省按合同+金额+随机派生（旧调用兼容） */
  sourceKey?: string;
}): Promise<RefundEscrowResult> {
  const amountCents = Math.round(opts.amountYuan * 100);
  const amountYuan = amountCents / 100;
  if (!(amountCents > 0)) return { ok: true, skipped: true, refundRef: null, channel: null, amountYuan: 0 };
  const svc = getServiceClient();

  const { data: payRows } = await svc
    .from("payments")
    .select("id, channel, provider, provider_payment_id, amount, status")
    .eq("contract_id", opts.contractId)
    .in("status", ["SUCCEEDED", "REFUNDED", "PENDING"])
    .order("created_at", { ascending: false });
  const rows = (payRows ?? []) as Array<{ channel?: string | null; provider?: string | null; provider_payment_id?: string | null; amount?: number | null; status?: string }>;
  const pay = rows.find((r) => r.status === "SUCCEEDED");
  if (!pay) {
    return { ok: true, skipped: true, refundRef: null, channel: null, amountYuan };
  }
  const channel = (pay.channel || pay.provider || "mock").toLowerCase();
  const succeededCents = rows.filter((r) => r.status === "SUCCEEDED")
    .reduce((sum, r) => sum + Math.round(Number(r.amount ?? 0) * 100), 0);
  const reservedCents = rows.filter((r) =>
    r.status === "REFUNDED" ||
    (r.status === "PENDING" && /^(mock_refund_|refund_pending_)/.test(String(r.provider_payment_id ?? ""))),
  ).reduce((sum, r) => sum + Math.round(Number(r.amount ?? 0) * 100), 0);
  if (reservedCents + amountCents > succeededCents) {
    return {
      ok: false, error: "REFUND_EXCEEDS_AVAILABLE", refundRef: null, channel, amountYuan,
    };
  }

  const sourceKey = opts.sourceKey ?? `legacy_refund:${opts.contractId}:${amountCents}:${crypto.randomUUID()}`;
  const placeholderRef = channel === "mock"
    ? `mock_refund_${hashKey(sourceKey)}`
    : `refund_pending_${hashKey(sourceKey)}`;

  const { data: placeholder, error: placeholderError } = await svc
    .from("payments")
    .insert({
      contract_id: opts.contractId,
      channel,
      amount: amountYuan,
      status: "PENDING",
      provider: channel,
      provider_payment_id: placeholderRef,
    })
    .select("id, status")
    .maybeSingle();
  if (placeholderError) {
    const code = (placeholderError as { code?: string }).code;
    if (code === "23505") {
      const { data: existing } = await svc
        .from("payments")
        .select("id, status, provider_payment_id")
        .eq("channel", channel)
        .eq("provider_payment_id", placeholderRef)
        .maybeSingle();
      const ex = existing as { status?: string; provider_payment_id?: string | null } | null;
      return {
        ok: ex?.status === "REFUNDED",
        idempotent: true,
        error: ex?.status === "REFUNDED" ? undefined : "REFUND_IN_PROGRESS_OR_FAILED",
        refundRef: ex?.provider_payment_id ?? placeholderRef,
        channel,
        amountYuan,
      };
    }
    throw placeholderError;
  }
  const placeholderId = (placeholder as { id?: string } | null)?.id;

  let refundRef: string | null = placeholderRef;
  let ok = false;
  if (channel === "mock") {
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
        refundRef = result?.refundId ?? placeholderRef;
        ok = false;
      }
    } catch {
      ok = false;
    }
  }

  const finalRef = ok ? refundRef : placeholderRef;
  const patch = { status: ok ? "REFUNDED" : "FAILED", provider_payment_id: finalRef };
  const updateQuery = placeholderId
    ? svc.from("payments").update(patch).eq("id", placeholderId)
    : svc.from("payments").update(patch).eq("contract_id", opts.contractId).eq("provider_payment_id", placeholderRef);
  const { error: updateError } = await updateQuery;
  if (updateError) throw updateError;

  return { ok, refundRef: ok ? finalRef : null, channel, amountYuan };
}
