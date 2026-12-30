import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

/**
 * 统一原子钱包封装（20270101_financial_atomicity_and_ledgers）：
 * 全部经 SECURITY DEFINER RPC 行锁+幂等键入账/扣款，杜绝读-改-写并发丢更新与双付。
 * RPC 缺席（本地未迁移环境）时回落旧读改写路径（与 feedback creditWalletOnce 同姿态），
 * 已迁移环境恒走原子路。
 */

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };

async function callRpc(svc: Svc, fnName: string, args: Record<string, unknown>): Promise<RpcResult> {
  if (typeof svc.rpc !== "function") {
    return { data: null, error: { code: "PGRST202", message: `${fnName} not found (rpc missing)` } };
  }
  return svc.rpc(fnName, args) as unknown as Promise<RpcResult>;
}

function isMissingRpc(error: unknown, fnName: string): boolean {
  const e = error as { code?: string; message?: string } | null;
  if (!e) return false;
  if (e.code === "PGRST202" || e.code === "42883") return true;
  const m = String(e.message ?? "");
  return m.includes(fnName) && /not find|does not exist|schema cache|Could not find/i.test(m);
}

async function ensureWalletRow(svc: Svc, userId: string): Promise<void> {
  const { data } = await svc.from("provider_wallets").select("id").eq("provider_id", userId).maybeSingle();
  if (!data) await svc.from("provider_wallets").insert({ provider_id: userId, balance: 0 });
}

async function getBalanceCents(svc: Svc, userId: string): Promise<number> {
  const { data } = await svc.from("provider_wallets").select("balance").eq("provider_id", userId).maybeSingle();
  return Math.round(Number((data as { balance?: number } | null)?.balance ?? 0) * 100);
}

async function logExistsByKey(svc: Svc, key: string): Promise<boolean> {
  const { data } = await svc.from("wallet_logs").select("id").eq("idempotency_key", key).limit(1);
  return !!data && (data as unknown[]).length > 0;
}

export interface WalletAtomicLog {
  type: string;
  orderId?: string | null;
  description: string;
  idempotencyKey: string;
}

/** 原子入账：返回 true 表示本次真实入账（幂等重放返回 false）。 */
export async function creditWalletAtomic(
  svc: Svc,
  userId: string,
  cents: number,
  log: WalletAtomicLog,
): Promise<boolean> {
  const amountCents = Math.round(cents);
  if (!(amountCents > 0)) return false;
  const { data, error } = await callRpc(svc, "credit_wallet_once", {
    p_provider_id: userId,
    p_cents: amountCents,
    p_type: log.type,
    p_order_id: log.orderId ?? null,
    p_description: log.description,
    p_idempotency_key: log.idempotencyKey,
  });
  if (!error) return data === true;
  if (!isMissingRpc(error, "credit_wallet_once")) {
    const e = error as { message?: string; code?: string };
    throw new Error(`credit_wallet_once failed (${e.code ?? "?"}): ${e.message ?? "unknown"}`);
  }
  try {
    if (await logExistsByKey(svc, log.idempotencyKey)) return false;
  } catch { /* idempotency_key 列缺席走下方 marker 查重 */ }
  const { data: markerHit } = await svc
    .from("wallet_logs").select("id").eq("provider_id", userId).like("description", `%${log.idempotencyKey}%`).limit(1);
  if (markerHit && (markerHit as unknown[]).length > 0) return false;
  await ensureWalletRow(svc, userId);
  const before = await getBalanceCents(svc, userId);
  await svc.from("provider_wallets")
    .update({ balance: (before + amountCents) / 100, updated_at: new Date().toISOString() })
    .eq("provider_id", userId);
  await svc.from("wallet_logs").insert({
    provider_id: userId, amount: amountCents / 100, type: log.type,
    order_id: log.orderId ?? null, description: log.description,
  });
  return true;
}

/** 原子扣款：余额不足或幂等重放返回 false（不部分扣款）。 */
export async function debitWalletAtomic(
  svc: Svc,
  userId: string,
  cents: number,
  log: WalletAtomicLog,
): Promise<boolean> {
  const amountCents = Math.round(cents);
  if (!(amountCents > 0)) return false;
  const { data, error } = await callRpc(svc, "debit_wallet_once", {
    p_provider_id: userId,
    p_cents: amountCents,
    p_type: log.type,
    p_order_id: log.orderId ?? null,
    p_description: log.description,
    p_idempotency_key: log.idempotencyKey,
  });
  if (!error) return data === true;
  if (!isMissingRpc(error, "debit_wallet_once")) {
    const e = error as { message?: string; code?: string };
    throw new Error(`debit_wallet_once failed (${e.code ?? "?"}): ${e.message ?? "unknown"}`);
  }
  try {
    if (await logExistsByKey(svc, log.idempotencyKey)) return false;
  } catch { /* 列缺席回落 */ }
  const before = await getBalanceCents(svc, userId);
  if (before < amountCents) return false;
  await svc.from("provider_wallets")
    .update({ balance: (before - amountCents) / 100, updated_at: new Date().toISOString() })
    .eq("provider_id", userId);
  await svc.from("wallet_logs").insert({
    provider_id: userId, amount: -amountCents / 100, type: log.type,
    order_id: log.orderId ?? null, description: log.description,
  });
  return true;
}

export interface MilestoneReleaseAtomicResult {
  credited: boolean;
  reason: string;
  balanceAfterCents: number;
}

/** 里程碑行单事务放款：翻行状态+入账+流水一步完成（RPC 失败回落 CAS 先行再入账）。 */
export async function releaseMilestoneRowAtomic(
  svc: Svc,
  input: {
    rowId: string;
    contractId: string;
    providerId: string;
    netCents: number;
    marker: string;
    description: string;
    type: string;
    nowIso: string;
    expectedStatus: string;
  },
): Promise<MilestoneReleaseAtomicResult> {
  const { data, error } = await callRpc(svc, "release_milestone_row_once", {
    p_row_id: input.rowId,
    p_provider_id: input.providerId,
    p_net_cents: Math.round(input.netCents),
    p_marker: input.marker,
    p_description: input.description,
    p_type: input.type,
    p_now: input.nowIso,
  });
  if (!error && data && typeof data === "object") {
    const d = data as { credited?: boolean; reason?: string; balance_after_cents?: number };
    return {
      credited: d.credited === true,
      reason: String(d.reason ?? "ok"),
      balanceAfterCents: Math.round(Number(d.balance_after_cents ?? 0)),
    };
  }
  if (error && !isMissingRpc(error, "release_milestone_row_once")) {
    const e = error as { message?: string; code?: string };
    throw new Error(`release_milestone_row_once failed (${e.code ?? "?"}): ${e.message ?? "unknown"}`);
  }
  const { data: flipped, error: flipErr } = await svc
    .from("milestone_schedules")
    .update({ status: "RELEASED", confirmed_at: input.nowIso })
    .eq("id", input.rowId)
    .eq("status", input.expectedStatus)
    .select("id");
  if (flipErr) throw flipErr;
  if (!flipped || (flipped as unknown[]).length === 0) {
    return { credited: false, reason: "already_released", balanceAfterCents: 0 };
  }
  const credited = await creditWalletAtomic(svc, input.providerId, input.netCents, {
    type: input.type,
    orderId: input.contractId,
    description: input.description,
    idempotencyKey: input.marker,
  });
  const balanceAfterCents = credited ? await getBalanceCents(svc, input.providerId) : 0;
  return { credited, reason: credited ? "ok" : "already_credited", balanceAfterCents };
}

/** 取消已托管合同单事务：作废合同+补偿入账（RPC 失败回落 CAS+幂等入账）。 */
export async function cancelHeldContractAtomic(
  svc: Svc,
  input: { contractId: string; providerId: string; compCents: number; marker: string; description: string },
): Promise<boolean> {
  const { data, error } = await callRpc(svc, "cancel_held_contract_once", {
    p_contract_id: input.contractId,
    p_provider_id: input.providerId,
    p_comp_cents: Math.round(input.compCents),
    p_marker: input.marker,
    p_description: input.description,
  });
  if (!error) return data === true;
  if (!isMissingRpc(error, "cancel_held_contract_once")) {
    const e = error as { message?: string; code?: string };
    throw new Error(`cancel_held_contract_once failed (${e.code ?? "?"}): ${e.message ?? "unknown"}`);
  }
  const { data: flipped } = await svc
    .from("contracts")
    .update({ fund_status: "CANCELLED", negotiation_status: "VOIDED" })
    .eq("id", input.contractId)
    .eq("fund_status", "HELD")
    .select("id");
  if (!flipped || (flipped as unknown[]).length === 0) return false;
  if (input.compCents > 0) {
    await creditWalletAtomic(svc, input.providerId, input.compCents, {
      type: "cancel_compensation",
      orderId: input.contractId,
      description: input.description,
      idempotencyKey: input.marker,
    });
  }
  return true;
}
