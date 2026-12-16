import type { SupabaseClient } from "@supabase/supabase-js";
import { getProtocol } from "@/base/order/protocol-definitions";

type Svc = SupabaseClient;

export interface OpenDisputeContract {
  id: string;
  customer_id: string;
  provider_id: string;
  protocol_id?: string | null;
  amount?: number | null;
}

/**
 * 批13 正规争议开案（承接原 orders/[id] 的 applyDisputeOpen 活体逻辑）：
 * 金额分级通道（green/yellow/red）→ 规则小法官生成参考比例 → disputes 建单 →
 * 对方通知（正确 content 列 + 深链 + metadata，写失败必告警，修复 P0 静默丢失）→ 系统事件气泡。
 * 返回 updates 由调用方以 CAS 落 contracts（dispute_status=OPEN、auto_complete_at=null）。
 */
export async function openDisputeForContract(
  svc: Svc,
  input: {
    contract: OpenDisputeContract;
    userId: string;
    action?: string;
    reason?: string | null;
    evidence?: unknown;
  },
): Promise<{ ok: true; channel: string; aiSuggestedRatio: number | null; updates: Record<string, unknown> } | { ok: false }> {
  const { contract, userId } = input;
  const action = input.action ?? "open_dispute";
  const amount = Number(contract.amount ?? 0);

  const protocolDef = contract.protocol_id ? getProtocol(contract.protocol_id) : undefined;
  const channels = protocolDef?.dispute?.channels;
  let channel = "red";
  if (channels) {
    if (amount <= channels.green.maxAmount) channel = "green";
    else if (channels.yellow && amount <= channels.yellow.maxAmount) channel = "yellow";
  }

  // 争议触发即自动生成 AI 调解比例（确定性规则小法官；失败不阻断开争议）
  let aiSuggestedRatio: number | null = null;
  let aiRationale: string | null = null;
  const reasonText =
    input.reason ||
    (action === "open_dispute_after_complete" ? "质保争议" : action === "report_no_show" ? "对方未到" : "服务争议");
  try {
    const { ruleJudge } = await import("@/base/ai/judge");
    const { mapReasonEnum } = await import("@/lib/dispute/proposal-settle");
    const verdict = ruleJudge({
      reason: mapReasonEnum(reasonText),
      evidence: typeof input.evidence === "string" ? input.evidence : JSON.stringify(input.evidence ?? ""),
      responderText: "",
      amountYuan: amount,
      promiseHints: [],
    });
    aiSuggestedRatio = verdict.refundPct;
    aiRationale = verdict.rationale;
  } catch {
    /* AI 建议缺席不阻断开争议 */
  }

  const { error: disputeCreateError } = await svc.from("disputes").insert({
    contract_id: contract.id,
    initiator_id: userId,
    protocol_id: contract.protocol_id ?? null,
    channel,
    reason: reasonText,
    evidence: input.evidence || null,
    ai_suggested_ratio: aiSuggestedRatio,
    ai_rationale: aiRationale,
  });
  if (disputeCreateError) {
    console.warn("[dispute/open] create failed:", disputeCreateError.message ?? disputeCreateError);
    return { ok: false };
  }

  // 批19A AI 动作留痕：争议自动调解建议生成（采纳率以双方是否走 propose 接受为准，后续可回填）
  try {
    const { logAiAction } = await import("@/lib/ai/action-log");
    await logAiAction(svc, {
      actionType: "dispute_mediation",
      actorUserId: userId,
      contractId: contract.id,
      status: aiSuggestedRatio != null ? "ok" : "empty",
      adopted: null,
      metadata: { channel, suggestedRatio: aiSuggestedRatio },
    });
  } catch {
    /* 留痕失败不阻断开争议 */
  }

  const otherPartyId = contract.customer_id === userId ? contract.provider_id : contract.customer_id;
  const { error: notifyError } = await svc.from("notifications").insert({
    user_id: otherPartyId,
    title: "纠纷已开启",
    content: `订单 ${contract.id.slice(0, 8)}... 发起了纠纷，款项已冻结，请及时处理`,
    type: "arbitration",
    link_url: `/workspace/contracts/${contract.id}`,
    metadata: { contractId: contract.id, category: "dispute" },
  });
  if (notifyError) {
    // 批13 P0 修复：通知失败必须告警（旧实现误写 body 列且吞错，对方铃铛永远收不到）
    console.error("[dispute/open] counterparty notification failed:", notifyError.message ?? notifyError);
  }

  try {
    const { writeSystemEvent } = await import("@/lib/chat/system-event");
    await writeSystemEvent(contract.id, "一方已发起争议，款项冻结，等待双方举证与协商。", svc);
  } catch (eventErr) {
    console.warn("[dispute/open] system event skipped:", eventErr instanceof Error ? eventErr.message : String(eventErr));
  }

  return { ok: true, channel, aiSuggestedRatio, updates: { dispute_status: "OPEN", auto_complete_at: null } };
}
