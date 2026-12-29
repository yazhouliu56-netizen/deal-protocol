import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

/**
 * 批12 A1 极速预授权直签：
 * - 发单时买家已预授权（暂不扣款）；接单建约瞬间直接原子进全款托管 HELD，
 *   跳过「等待买家二次手动付款」的流失断点。仅 mock 通道可瞬间生效（本地测试通道）；
 *   真实通道须走支付回调，本助手不假成功。
 * - 仅 A1 直签（无报价协商轮次）：A2 带报价须买家先确认、B 比选须选标，均不走直通。
 */
export function isPreauthEligible(input: {
  quoteMode?: string | null;
  channel?: string | null;
  hasQuoteAmount: boolean;
}): boolean {
  const channel = input.channel ?? process.env.PAYMENT_CHANNEL ?? "mock";
  if (channel !== "mock") return false;
  if (input.quoteMode === "B") return false;
  if (input.hasQuoteAmount) return false;
  return true;
}

export async function applyPreauthorizedHeld(
  svc: Svc,
  input: {
    contractId: string;
    customerId: string | null;
    providerId: string | null;
    demandId: string | null;
    channel: string;
  },
): Promise<{ held: boolean; alreadyHeld?: boolean }> {
  const nowIso = new Date().toISOString();
  // 锁定条款（与 payment/create DRAFT 锁定同口径：仲裁条款同意位）
  let termsJson: string | undefined;
  try {
    const { data: crow } = await svc.from("contracts").select("terms, amount").eq("id", input.contractId).maybeSingle();
    const termsRaw = (crow as { terms?: string | null } | null)?.terms;
    if (termsRaw) {
      const obj = JSON.parse(termsRaw) as Record<string, unknown>;
      obj.arbitrationAgreement = true;
      termsJson = JSON.stringify(obj);
    }
  } catch {
    /* 条款解析失败不阻断托管（金额以 contracts.amount 为准） */
  }
  const { data: advanced } = await svc
    .from("contracts")
    .update({
      fund_status: "HELD",
      negotiation_status: "LOCKED",
      agreed_by_customer_at: nowIso,
      agreed_by_provider_at: nowIso,
      ...(termsJson ? { terms: termsJson } : {}),
    })
    .eq("id", input.contractId)
    .in("fund_status", ["PENDING", "PENDING_HELD"])
    .select("id, amount");
  if (!advanced || (advanced as unknown[]).length === 0) {
    const { data: cur } = await svc.from("contracts").select("fund_status").eq("id", input.contractId).maybeSingle();
    if ((cur as { fund_status?: string } | null)?.fund_status === "HELD") return { held: true, alreadyHeld: true };
    return { held: false };
  }
  const amount = Number(((advanced as Array<{ amount?: number }>)[0])?.amount ?? 0);
  const { error: ledgerErr } = await svc.from("payments").insert({
    contract_id: input.contractId,
    channel: input.channel,
    amount,
    status: "SUCCEEDED",
    provider: "mock",
    provider_payment_id: `mock_preauth_${crypto.randomUUID()}`,
  });
  if (ledgerErr) {
    console.error("[preauth] payments ledger insert failed, rolling back HELD:", ledgerErr.message);
    await svc.from("contracts").update({ fund_status: "PENDING_HELD", negotiation_status: "DRAFT" })
      .eq("id", input.contractId).eq("fund_status", "HELD")
      .then(() => {}, () => {});
    return { held: false };
  }
  try {
    const { addContractEvent } = await import("@/lib/contract/events");
    await addContractEvent({
      contractId: input.contractId,
      actorId: input.customerId ?? input.providerId ?? "system",
      fromStatus: "PENDING_HELD",
      toStatus: "HELD",
      action: "PAYMENT_ESCROW_HELD",
      metadata: JSON.stringify({ channel: input.channel, amount, preAuthorized: true }),
    });
  } catch { /* 事件留痕失败不阻断托管结论 */ }
  try {
    const { writeSystemEvent } = await import("@/lib/chat/system-event");
    await writeSystemEvent(input.contractId, "⚡ 极速直签已生效：款项已到平台暂存，服务方干完活、您确认后才扣款放款，可以开始服务了。", svc);
  } catch { /* 系统气泡失败不阻断 */ }
  try {
    const { appendEvidence } = await import("@/modules/m11-evidence-log/evidence-chain");
    await appendEvidence({
      orderId: input.contractId,
      eventType: "PAYMENT_ESCROW_HELD",
      payload: { channel: input.channel, amount, preAuthorized: true },
      capturedBy: input.customerId ?? undefined,
    });
  } catch { /* 证据链失败不阻断 */ }
  // 成交即退 ¥1 诚意金（缴过才退；失败不阻断托管结论）
  if (input.demandId) {
    try {
      const { refundPublishDepositOnHeld } = await import("@/lib/demand/publish-deposit");
      await refundPublishDepositOnHeld(svc, input.demandId, input.customerId);
    } catch { /* 诚意金退还失败不影响托管成立 */ }
  }
  const notes: Array<Record<string, unknown>> = [];
  if (input.providerId) notes.push({ user_id: input.providerId, title: "已付到平台暂存（极速直签）", content: "下单人已开通极速直签：接单后款项自动到平台暂存，服务完成、确认后才放款，请按约定开始服务。", type: "payment", link_url: `/workspace/contracts/${input.contractId}`, metadata: { contractId: input.contractId, category: "order", preAuthorized: true } });
  if (input.customerId) notes.push({ user_id: input.customerId, title: "极速直签已生效", content: "极速直签已完成，全款已到平台暂存，服务方干完活、您确认后才扣款。", type: "payment", link_url: `/workspace/contracts/${input.contractId}`, metadata: { contractId: input.contractId, category: "order", preAuthorized: true } });
  if (notes.length > 0) await svc.from("notifications").insert(notes).then(() => {}, () => {});
  return { held: true };
}
