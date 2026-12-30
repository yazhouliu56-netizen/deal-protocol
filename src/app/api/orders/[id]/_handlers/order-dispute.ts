/**
 * 争议子处理器（仲裁结案/争议后结算；开争议已于批13 收编正规库 open-dispute 并委托）。
 * HTTP 行为与状态码逐字守恒。
 */
import { getServiceClient } from "@/lib/supabase-client";
import { calculateMultiPartySplit } from "@/base/money/escrow";
import { appendEvidence } from "@/modules/m11-evidence-log/evidence-chain";
import type { getProtocol } from "@/base/order/protocol-definitions";
// 批13：开争议逻辑收编于此（content 深链通知修复 P0 静默丢失），legacy PATCH 仅委托兼容
import { openDisputeForContract } from "@/lib/dispute/open-dispute";

/** 通知写入回调（由 PATCH 主链注入，保持单一实现）。 */
export type NotifyFn = (n: { userId: string; title: string; body: string; type: string }) => Promise<void>;

/** auth() 会话的 supabase 客户端（与原 route.ts 同源）。 */
type SupabaseClient = NonNullable<
  Awaited<ReturnType<typeof import("@/lib/auth")["auth"]>>
> extends infer S
  ? S extends { supabase: infer C }
    ? C
    : never
  : never;

/** 争议子处理器共享上下文。 */
export interface DisputeContext {
  id: string;
  contract: {
    amount: number;
    customer_id: string;
    provider_id: string;
    protocol_id: string;
    fund_status: string;
    service_stage: number;
  };
  userId: string;
  body: Record<string, unknown>;
  reason?: string;
  evidence?: unknown;
}

type Updates = Record<string, unknown>;

/**
 * 开争议（open_dispute / open_dispute_after_complete / report_no_show）：批13 起委托正规库
 * openDisputeForContract（金额分级通道 + AI 小法官比例 + disputes 建单 + content 深链通知）。
 * 返回 null 表示建单失败（调用方透传既有 500）。
 */
export async function applyDisputeOpen(
  ctx: DisputeContext,
  action: string,
  insertNotification: NotifyFn,
): Promise<Updates | null> {
  void insertNotification; // 通知由正规库以 content+深链发送（旧 legacy notify 误写 body 列已随之退役）
  const svc = getServiceClient();
  const opened = await openDisputeForContract(svc, {
    contract: { ...ctx.contract, id: ctx.id },
    userId: ctx.userId,
    action,
    reason: ctx.reason ?? null,
    evidence: ctx.evidence ?? null,
  });
  if (!opened.ok) return null;
  return opened.updates;
}

/**
 * 仲裁结案（resolve_dispute）：五五开默认裁决经 escrow 确定性分账原语
 * （P0-2 收编口径守恒），败方信用联动 + 存证链落账。
 */
export async function applyResolveDispute(
  ctx: DisputeContext,
  protocolDef: ReturnType<typeof getProtocol>,
  supabase: SupabaseClient,
  insertNotification: NotifyFn,
): Promise<Updates> {
  void protocolDef;
  const { id, contract, body } = ctx;
  const resolution = ctx.reason || "仲裁结案";

  const { data: dispute } = await supabase
    .from('disputes')
    .select('llm_verdict')
    .eq('contract_id', id)
    .eq('status', 'OPEN')
    .single();
  void dispute;

  // P0-2 收编：默认五五开裁决不再内联 `amount * 0.5`，改由 escrow 确定性
  // 分账原语承载（1 人群组 · 50% 口径 = 双方各半，金额守恒由 base 保证）。
  const split = calculateMultiPartySplit(contract.amount, 0.5, 1);
  const providerAmount = (body.providerAmount as number) ?? split.providerIncome;
  const customerAmount = (body.customerAmount as number) ?? split.platformIncome;
  const verdict = { providerAmount, customerAmount };

  await supabase
    .from('disputes')
    .update({
      status: "RESOLVED",
      resolution,
      loser_id: (body.loserId as string) || null,
      llm_verdict: JSON.stringify(verdict),
      llm_confidence: body.llmConfidence as number | undefined,
    })
    .eq('contract_id', id)
    .eq('status', 'OPEN');

  if (body.loserId) {
    try {
      const { data: loser } = await supabase
        .from('profiles')
        .select('dispute_losses')
        .eq('id', body.loserId)
        .single();

      await supabase
        .from('profiles')
        .update({ dispute_losses: (loser?.dispute_losses ?? 0) + 1 })
        .eq('id', body.loserId);
    } catch (e) {
      console.warn("Failed to update dispute_losses on profiles:", e);
    }

    const { updateCredit } = await import("@/modules/m07-credit/credit-engine");
    const ev = await appendEvidence({
      eventType: 'dispute_resolved',
      payload: {
        contract_id: id,
        loser_id: body.loserId,
        action: 'auto_settlement',
      },
    });
    if (!ev) throw new Error('Failed to append evidence for dispute resolution');
    await updateCredit({ userId: body.loserId as string, eventType: 'violation', evidenceId: ev.id, description: 'Dispute lost - auto settlement' }).catch(() => {});
  }

  await Promise.all([
    insertNotification({ userId: contract.customer_id, title: "纠纷已解决", body: `订单 ${id.slice(0, 8)}... 纠纷已解决，请查看结果`, type: "dispute" }),
    insertNotification({ userId: contract.provider_id, title: "纠纷已解决", body: `订单 ${id.slice(0, 8)}... 纠纷已解决，请查看结果`, type: "dispute" }),
  ]);

  return { dispute_status: "RESOLVED" };
}

/**
 * 争议后结算（settle_after_dispute）：以最近一次 RESOLVED 争议的裁决金额
 * 为准（缺省回落五五开 escrow 口径），经 createRefundTransactions 结算。
 */
export async function buildSettleAfterDisputeUpdates(
  ctx: DisputeContext,
  supabase: SupabaseClient,
  createRefundTransactions: typeof import("@/lib/contract/refund")["createRefundTransactions"],
): Promise<Updates> {
  const { id, contract, body } = ctx;
  const { data: dispute } = await supabase
    .from('disputes')
    .select('llm_verdict')
    .eq('contract_id', id)
    .eq('status', 'RESOLVED')
    .order('updated_at', { ascending: false })
    .limit(1);

  // P0-2 收编：默认分账经 escrow 原语（与 resolve_dispute 同一口径，杜绝
  // 路由内两处 0.5 各自实现的分叉风险）。
  const settleSplit = calculateMultiPartySplit(contract.amount, 0.5, 1);
  let providerAmount = settleSplit.providerIncome;
  let customerAmount = settleSplit.platformIncome;
  const lastDispute = dispute?.[0];
  if (lastDispute?.llm_verdict) {
    try {
      const v = JSON.parse(lastDispute.llm_verdict);
      providerAmount = v.providerAmount ?? providerAmount;
      customerAmount = v.customerAmount ?? customerAmount;
    } catch { /* use defaults */ }
  }

  const refund = { provider: providerAmount, customer: customerAmount };
  try {
    await createRefundTransactions(id, contract.customer_id, contract.provider_id, refund, "DISPUTE_REFUND", { sourceKey: `order_dispute_settle:${id}` });
  } catch (e) {
    console.warn("Dispute settlement failed:", e);
  }
  void body;

  return { fund_status: "SETTLED", settled_at: new Date().toISOString() };
}
