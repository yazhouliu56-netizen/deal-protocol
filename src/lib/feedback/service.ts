import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  BOOST_COLD_WINDOW_HOURS,
  BOOST_WINDOW_HOURS,
  computeBoostAssist,
  computePerfPayouts,
  detectClosedCircle,
  detectSmallRapidPairs,
  isPerfectEligible,
  waterValveForBalance,
  weekOfMs,
  weekRangeIso,
  type SmallRapidPairWarning,
  type WaterValve,
} from "./core";

type Svc = SupabaseClient;

const r2 = (n: number) => Math.round(n * 100) / 100;

function parseTerms(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const v = JSON.parse(raw) as unknown;
      return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return typeof raw === "object" ? (raw as Record<string, unknown>) : {};
}

async function ensureWalletRow(svc: Svc, userId: string): Promise<void> {
  const { data } = await svc.from("provider_wallets").select("id").eq("provider_id", userId).maybeSingle();
  if (!data) await svc.from("provider_wallets").insert({ provider_id: userId, balance: 0 });
}

async function getBalanceCents(svc: Svc, userId: string): Promise<number> {
  const { data } = await svc.from("provider_wallets").select("balance").eq("provider_id", userId).maybeSingle();
  return Math.round(Number((data as { balance?: number } | null)?.balance ?? 0) * 100);
}

async function setBalanceCents(svc: Svc, userId: string, cents: number): Promise<void> {
  await svc
    .from("provider_wallets")
    .update({ balance: cents / 100, updated_at: new Date().toISOString() })
    .eq("provider_id", userId);
}

async function walletLogExists(svc: Svc, providerId: string, type: string, marker: string): Promise<boolean> {
  const { data } = await svc
    .from("wallet_logs")
    .select("id")
    .eq("provider_id", providerId)
    .eq("type", type)
    .like("description", `%${marker}%`)
    .limit(1);
  return !!data && (data as unknown[]).length > 0;
}

function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  if (!e) return false;
  return e.code === "23505" || /duplicate key|unique/i.test(String(e.message ?? ""));
}

/** RPC 函数尚未迁移上库时的缺失信号（仅此情形回落旧路径，其余错误照常抛出不吞）。 */
function isMissingRpc(error: unknown, fnName: string): boolean {
  const e = error as { code?: string; message?: string } | null;
  if (!e) return false;
  if (e.code === "PGRST202" || e.code === "42883") return true;
  const m = String(e.message ?? "");
  return m.includes(fnName) && /not find|does not exist|schema cache|Could not find/i.test(m);
}

/** 入钱包+流水（marker 幂等）：优先 20261230 原子 RPC；仅 RPC 未上库时回落旧路径保活。
 * 返回本笔新入账分（已入账返回 0）；RPC 真实失败抛出，调用方按未入账续跑补结。 */
export async function creditWalletOnce(
  svc: Svc,
  userId: string,
  cents: number,
  log: { type: string; orderId?: string | null; description: string; marker: string },
): Promise<number> {
  if (cents <= 0) return 0;
  const { data, error } = await svc.rpc("credit_provider_wallet_once", {
    p_provider_id: userId,
    p_cents: cents,
    p_type: log.type,
    p_order_id: log.orderId ?? null,
    p_description: log.description,
    p_marker: log.marker,
  });
  if (!error) return Math.round(Number(data ?? 0));
  if (!isMissingRpc(error, "credit_provider_wallet_once")) {
    const e = error as { message?: string; code?: string };
    throw new Error(`credit_provider_wallet_once failed (${e.code ?? "?"}): ${e.message ?? "unknown"}`);
  }
  if (await walletLogExists(svc, userId, log.type, log.marker)) return 0;
  await ensureWalletRow(svc, userId);
  const before = await getBalanceCents(svc, userId);
  await setBalanceCents(svc, userId, before + cents);
  await svc.from("wallet_logs").insert({
    provider_id: userId,
    amount: cents / 100,
    type: log.type,
    order_id: log.orderId ?? null,
    description: log.description,
  });
  return cents;
}

// ── 完美单标记 ──

export interface PerfectMarkResult {
  marked: boolean;
  excludedReason: string | null;
  weekOf: string | null;
}

/**
 * 完美单标记：已结算 ∧（无责申诉保护 ∨ 客户五星 ∧ 无被裁定担责争议）才成单；
 * 闭环互刷异常单仍落行但 excluded_reason='closed_circle' 剔除公共绩效。
 */
export async function markPerfectOrder(
  svc: Svc,
  contractId: string,
  opts: { appealProtected?: boolean; source?: "settlement" | "appeal_protected" | "weekly_scan" } = {},
): Promise<PerfectMarkResult> {
  const none: PerfectMarkResult = { marked: false, excludedReason: null, weekOf: null };
  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, amount, fund_status, settled_at, created_at")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    id: string; customer_id?: string | null; provider_id?: string | null; amount?: number | null;
    fund_status?: string | null; settled_at?: string | null; created_at?: string | null;
  } | null;
  if (!c?.customer_id || !c?.provider_id) return none;

  const { data: review } = await svc
    .from("order_reviews")
    .select("rating")
    .eq("contract_id", contractId)
    .eq("reviewer_id", c.customer_id)
    .maybeSingle();
  const rating = (review as { rating?: number | null } | null)?.rating ?? null;

  const { data: disputes } = await svc
    .from("disputes")
    .select("status, initiator_id")
    .eq("contract_id", contractId)
    .limit(20);
  const sustainedFault = ((disputes ?? []) as Array<{ status?: string; initiator_id?: string | null }>).some(
    (d) => (d.status === "RESOLVED" || d.status === "CLOSED") && d.initiator_id === c.customer_id,
  );

  const appealProtected = opts.appealProtected === true;
  if (!isPerfectEligible({ fundStatus: c.fund_status, customerRating: rating, sustainedFault, appealProtected })) {
    return none;
  }

  const settledMs = c.settled_at ? Date.parse(c.settled_at) : c.created_at ? Date.parse(c.created_at) : Date.now();
  const weekOf = weekOfMs(Number.isFinite(settledMs) ? settledMs : Date.now());

  // 闭环互刷识别：该服务方近 30 天已结算对手方结构
  const since30 = new Date(Date.now() - 30 * 86400_000).toISOString();
  const { data: pairRows } = await svc
    .from("contracts")
    .select("customer_id, settled_at, created_at")
    .eq("provider_id", c.provider_id)
    .in("fund_status", ["SETTLED", "COMPLETED"])
    .gte("settled_at", since30)
    .limit(200);
  const history = ((pairRows ?? []) as Array<{ customer_id?: string | null; settled_at?: string | null; created_at?: string | null }>)
    .filter((r) => !!r.customer_id)
    .map((r) => ({
      customerId: r.customer_id as string,
      settledAtMs: Date.parse(r.settled_at ?? r.created_at ?? "") || 0,
    }));
  const excludedReason = detectClosedCircle(history, Date.now()) ? "closed_circle" : null;

  const { error } = await svc.from("perfect_orders").upsert(
    {
      contract_id: contractId,
      provider_id: c.provider_id,
      customer_id: c.customer_id,
      gmv_yuan: r2(Number(c.amount ?? 0)),
      week_of: weekOf,
      source: appealProtected ? "appeal_protected" : (opts.source ?? "settlement"),
      appeal_protected: appealProtected,
      excluded_reason: excludedReason,
    },
    { onConflict: "contract_id" },
  );
  if (error) return none;
  return { marked: true, excludedReason, weekOf };
}

/** 周结前置扫描：把当周已结算合同逐单尝试标记为完美单（口径同上）。 */
export async function scanPerfectOrdersWeek(svc: Svc, weekOf: string): Promise<number> {
  const { startIso, endIso } = weekRangeIso(weekOf);
  const { data } = await svc
    .from("contracts")
    .select("id")
    .in("fund_status", ["SETTLED", "COMPLETED"])
    .gte("settled_at", startIso)
    .lt("settled_at", endIso)
    .limit(500);
  let marked = 0;
  for (const row of (data ?? []) as Array<{ id: string }>) {
    const res = await markPerfectOrder(svc, row.id, { source: "weekly_scan" }).catch(() => null);
    if (res?.marked) marked += 1;
  }
  return marked;
}

async function sumLedgerKindInWeek(svc: Svc, kind: string, weekOf: string): Promise<number> {
  const { startIso, endIso } = weekRangeIso(weekOf);
  const { data } = await svc
    .from("commission_ledger_entries")
    .select("amount_yuan")
    .eq("ledger_kind", kind)
    .gte("created_at", startIso)
    .lt("created_at", endIso)
    .limit(2000);
  return r2(((data ?? []) as Array<{ amount_yuan?: number }>).reduce((s, r) => s + Number(r.amount_yuan ?? 0), 0));
}

// ── 供给侧绩效周结（每周一固定；测试端点可提前触发当周）──

export interface PerfSettleResult {
  weekOf: string;
  alreadySettled: boolean;
  poolYuan: number;
  markedPerfect: number;
  payouts: Array<{ providerId: string; amountYuan: number; orderCount: number }>;
  paidCents: number;
  /** 本轮跳过的已发放人（断点续跑不重发） */
  skippedAlreadyPaid: number;
  /** 小额高频同对手刷单留痕警告（<5 单基础防线，不拦截发放） */
  brushWarnings: SmallRapidPairWarning[];
}

/** 供给周结（断点续跑）：按 (provider_id, week_of) 过滤已发人逐人幂等发放，先入账后落行，
 * 半途失败下一轮只补未发人（入账 marker 幂等保证已发不重发、落行失败可补落）。 */
export async function settleSupplyPerfWeek(svc: Svc, weekOf: string): Promise<PerfSettleResult> {
  const { data: existingRows } = await svc
    .from("perf_payouts")
    .select("provider_id, amount_yuan, order_count")
    .eq("week_of", weekOf)
    .limit(500);
  const alreadyPaid = new Map<string, { amountYuan: number; orderCount: number }>();
  for (const r of (existingRows ?? []) as Array<{ provider_id: string; amount_yuan: number; order_count: number }>) {
    alreadyPaid.set(r.provider_id, { amountYuan: Number(r.amount_yuan), orderCount: Number(r.order_count ?? 0) });
  }
  const markedPerfect = await scanPerfectOrdersWeek(svc, weekOf);
  const poolYuan = await sumLedgerKindInWeek(svc, "supply_perf", weekOf);
  const { data: orders } = await svc
    .from("perfect_orders")
    .select("provider_id, customer_id, gmv_yuan, excluded_reason")
    .eq("week_of", weekOf)
    .limit(1000);
  const orderRows = (orders ?? []) as Array<{
    provider_id: string; customer_id?: string | null; gmv_yuan: number; excluded_reason?: string | null;
  }>;
  const brushWarnings = detectSmallRapidPairs(
    orderRows.map((o) => ({
      providerId: o.provider_id,
      customerId: o.customer_id ?? "",
      gmvYuan: Number(o.gmv_yuan ?? 0),
      excluded: !!o.excluded_reason,
    })),
  );
  const lines = computePerfPayouts(
    poolYuan,
    orderRows.map((o) => ({
      providerId: o.provider_id,
      gmvYuan: Number(o.gmv_yuan ?? 0),
      excluded: !!o.excluded_reason,
    })),
  );
  const payouts: PerfSettleResult["payouts"] = [];
  let paidCents = 0;
  let skippedAlreadyPaid = 0;
  let newlySettled = 0;
  for (const line of lines) {
    const done = alreadyPaid.get(line.providerId);
    if (done) {
      skippedAlreadyPaid += 1;
      payouts.push({ providerId: line.providerId, amountYuan: done.amountYuan, orderCount: done.orderCount });
      continue;
    }
    const cents = Math.round(line.amountYuan * 100);
    const marker = `batch21-perf:${weekOf}:${line.providerId}`;
    let paid: number;
    try {
      paid = await creditWalletOnce(svc, line.providerId, cents, {
        type: "perf_incentive",
        description: `服务质量绩效激励周结入账（${marker}）：¥${line.amountYuan}（完美单 ${line.orderCount} 单）`,
        marker,
      });
    } catch {
      continue; // 入账失败：本轮不落行、不计发放，下一轮补结（断点续跑）
    }
    paidCents += paid;
    const { error } = await svc.from("perf_payouts").insert({
      provider_id: line.providerId,
      week_of: weekOf,
      amount_yuan: line.amountYuan,
      order_count: line.orderCount,
      total_gmv_yuan: line.totalGmvYuan,
      status: "paid",
    });
    if (error && !isUniqueViolation(error)) continue; // 已入账未落行：下一轮入账返回 0 后补落行
    newlySettled += 1;
    payouts.push({ providerId: line.providerId, amountYuan: line.amountYuan, orderCount: line.orderCount });
  }
  return {
    weekOf,
    alreadySettled: skippedAlreadyPaid > 0 && newlySettled === 0,
    poolYuan,
    markedPerfect,
    payouts,
    paidCents,
    skippedAlreadyPaid,
    brushWarnings,
  };
}

// ── 需求侧账本余额与周结 ──

export async function getDemandFeedbackBalanceYuan(svc: Svc): Promise<number> {
  const { data: inflow } = await svc
    .from("commission_ledger_entries")
    .select("amount_yuan")
    .eq("ledger_kind", "demand_feedback")
    .limit(5000);
  const inflowTotal = ((inflow ?? []) as Array<{ amount_yuan?: number }>).reduce((s, r) => s + Number(r.amount_yuan ?? 0), 0);
  const { data: locked } = await svc.from("demand_boost_assists").select("amount_yuan").limit(5000);
  const lockedTotal = ((locked ?? []) as Array<{ amount_yuan?: number }>).reduce((s, r) => s + Number(r.amount_yuan ?? 0), 0);
  return r2(inflowTotal - lockedTotal);
}

export interface DemandSettleResult {
  settledSessions: number;
  totalPaidYuan: number;
}

/** 需求侧周结：满窗三态会话按已核销 consumed 发放，未核销 remaining 全额释放留痕后终态 settled。
 * 先入账（marker 幂等）→落 payout 行→CAS 翻终态；任一步失败本轮放弃、下一轮续跑，不丢钱不重发。 */
export async function settleDemandFeedbackWeek(svc: Svc, nowMs: number = Date.now()): Promise<DemandSettleResult> {
  const nowIso = new Date(nowMs).toISOString();
  const { data: sessions } = await svc
    .from("demand_boost_sessions")
    .select("id, beneficiary_id, consumed_yuan, remaining_yuan, released_yuan, status")
    .in("status", ["active", "expired", "settled"])
    .lte("expires_at", nowIso)
    .limit(500);
  let settledSessions = 0;
  let totalPaidYuan = 0;
  const weekOf = weekOfMs(nowMs);
  for (const s of (sessions ?? []) as Array<{
    id: string; beneficiary_id: string; consumed_yuan?: number; remaining_yuan?: number; released_yuan?: number; status?: string;
  }>) {
    const amountYuan = r2(Number(s.consumed_yuan ?? 0));
    const marker = `batch21-demand:${s.id}`;
    // 已终态收口过的会话跳过（payout 已落行 + settled + remaining 已释放归零；零核销会话同理）：
    // 兼容旧路径「payout 已落行但入账曾失败」的行——remaining 未归零时不跳过，继续向下补入账
    if (s.status === "settled" && Number(s.remaining_yuan ?? 0) === 0) {
      if (amountYuan <= 0) continue;
      const { data: paidRow } = await svc
        .from("demand_feedback_payouts")
        .select("id")
        .eq("session_id", s.id)
        .limit(1);
      if (paidRow && (paidRow as unknown[]).length > 0) continue;
    }
    if (amountYuan > 0) {
      let paid: number;
      try {
        paid = await creditWalletOnce(svc, s.beneficiary_id, Math.round(amountYuan * 100), {
          type: "demand_feedback",
          description: `守信助力回馈周结入账（${marker}）：¥${amountYuan}`,
          marker,
        });
      } catch {
        continue; // 入账失败：不落 payout、不翻终态，下一轮续跑补发
      }
      totalPaidYuan = r2(totalPaidYuan + paid / 100);
      const { error: payoutErr } = await svc.from("demand_feedback_payouts").insert({
        beneficiary_id: s.beneficiary_id,
        session_id: s.id,
        amount_yuan: amountYuan,
        week_of: weekOf,
        status: "paid",
      });
      if (payoutErr && !isUniqueViolation(payoutErr)) continue; // 已入账未落行：下一轮凭 marker 幂等补落行
    }
    const releaseYuan = r2(Number(s.remaining_yuan ?? 0));
    const releasedTotal = r2(Number(s.released_yuan ?? 0) + releaseYuan);
    const query = svc
      .from("demand_boost_sessions")
      .update({ status: "settled", remaining_yuan: 0, released_yuan: releasedTotal })
      .eq("id", s.id)
      .in("status", ["active", "expired", "settled"])
      .eq("remaining_yuan", Number(s.remaining_yuan ?? 0));
    const { data: firstTry, error: updErr } = await query.select("id");
    let updated = firstTry;
    if (updErr) {
      // released_yuan 列尚未迁移上库时降级为纯终态翻转（钱已幂等落账，列补齐后由迁移重算收口）
      const retry = await svc
        .from("demand_boost_sessions")
        .update({ status: "settled", remaining_yuan: 0 })
        .eq("id", s.id)
        .in("status", ["active", "expired", "settled"])
        .eq("remaining_yuan", Number(s.remaining_yuan ?? 0))
        .select("id");
      updated = retry.data;
    }
    if (updated && (updated as unknown[]).length > 0) settledSessions += 1;
  }
  return { settledSessions, totalPaidYuan };
}

// ── 钱包双卡实时汇总 ──

export interface FeedbackWeekSummary {
  weekOf: string;
  perf: {
    poolYuan: number;
    perfectGmvYuan: number;
    myPerfectCount: number;
    /** 当前预期绩效加奖率 %（当周池 ÷ 当周完美单成交额和；无完美单为 0） */
    expectedRatePct: number;
    /** 每周全优匿名金额榜（仅金额与匿名别名，绝不带账号标识） */
    anonymousTop: Array<{ alias: string; amountYuan: number }>;
  };
  demand: {
    balanceYuan: number;
    valve: WaterValve;
    message: string;
  };
}

const PAUSED_MESSAGE = "当前补贴余量已兑完，全网每成交新单实时注入恢复";

export async function getFeedbackWeekSummary(svc: Svc, userId: string, nowMs: number = Date.now()): Promise<FeedbackWeekSummary> {
  const weekOf = weekOfMs(nowMs);
  await scanPerfectOrdersWeek(svc, weekOf).catch(() => 0);
  const poolYuan = await sumLedgerKindInWeek(svc, "supply_perf", weekOf);
  const { data: orders } = await svc
    .from("perfect_orders")
    .select("provider_id, gmv_yuan, excluded_reason")
    .eq("week_of", weekOf)
    .limit(1000);
  const rows = (orders ?? []) as Array<{ provider_id: string; gmv_yuan: number; excluded_reason?: string | null }>;
  const included = rows.filter((o) => !o.excluded_reason);
  const perfectGmvYuan = r2(included.reduce((s, o) => s + Number(o.gmv_yuan ?? 0), 0));
  const myPerfectCount = included.filter((o) => o.provider_id === userId).length;
  const lines = computePerfPayouts(
    poolYuan,
    rows.map((o) => ({ providerId: o.provider_id, gmvYuan: Number(o.gmv_yuan ?? 0), excluded: !!o.excluded_reason })),
  ).sort((a, b) => b.amountYuan - a.amountYuan);
  const aliases = ["同行甲", "同行乙", "同行丙", "同行丁", "同行戊"];
  const balanceYuan = await getDemandFeedbackBalanceYuan(svc);
  const valve = waterValveForBalance(balanceYuan);
  return {
    weekOf,
    perf: {
      poolYuan,
      perfectGmvYuan,
      myPerfectCount,
      expectedRatePct: perfectGmvYuan > 0 ? Math.round((poolYuan / perfectGmvYuan) * 1000) / 10 : 0,
      anonymousTop: lines.slice(0, 5).map((l, i) => ({ alias: aliases[i] ?? `同行${i + 1}`, amountYuan: l.amountYuan })),
    },
    demand: {
      balanceYuan: Math.max(0, balanceYuan),
      valve,
      message: valve.paused ? PAUSED_MESSAGE : "本周守信回馈余量实时注入中，助力立减进行时",
    },
  };
}

// ── 72 小时助力会话 ──

export class BoostError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** 服务方守信确认（受益评价完成后由服务方确认对方守信，开启助力窗前置）。terms 合并写回（CAS 重读）。 */
export async function confirmProviderTrust(svc: Svc, contractId: string, providerId: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: contract } = await svc.from("contracts").select("id, provider_id, terms").eq("id", contractId).maybeSingle();
    const c = contract as { id: string; provider_id?: string | null; terms?: unknown } | null;
    if (!c) throw new BoostError("CONTRACT_NOT_FOUND", 404, "合同不存在");
    if (c.provider_id !== providerId) throw new BoostError("FORBIDDEN", 403, "仅本单服务方可以确认");
    const terms = parseTerms(c.terms);
    if (terms.providerTrustConfirmed === true) return;
    const merged = { ...terms, providerTrustConfirmed: true, providerTrustConfirmedAt: new Date().toISOString() };
    let query = svc.from("contracts").update({ terms: JSON.stringify(merged) }).eq("id", contractId);
    if (typeof c.terms === "string") query = query.eq("terms", c.terms);
    const { data: updated } = await query.select("id");
    if (updated && (updated as unknown[]).length > 0) return;
  }
  throw new BoostError("CONFLICT", 409, "合同条款刚有更新，请重试确认");
}

/**
 * 开启 72 小时助力窗：按时托管已结算 + 2 小时冷静窗 + 受益人客观评价 + 服务方守信确认。
 */
export async function createBoostSession(svc: Svc, contractId: string, beneficiaryId: string, nowMs: number = Date.now()) {
  const { data: existing } = await svc
    .from("demand_boost_sessions")
    .select("*")
    .eq("contract_id", contractId)
    .maybeSingle();
  if (existing) return existing as Record<string, unknown>;

  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, amount, fund_status, settled_at, terms")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    customer_id?: string | null; provider_id?: string | null; amount?: number | null;
    fund_status?: string | null; settled_at?: string | null; terms?: unknown;
  } | null;
  if (!c?.customer_id) throw new BoostError("CONTRACT_NOT_FOUND", 404, "合同不存在");
  if (c.customer_id !== beneficiaryId) throw new BoostError("FORBIDDEN", 403, "仅本单买家可开启助力");
  if (c.fund_status !== "SETTLED" && c.fund_status !== "COMPLETED") {
    throw new BoostError("NOT_SETTLED", 409, "合同结算后才可开启助力");
  }
  const settledMs = c.settled_at ? Date.parse(c.settled_at) : NaN;
  if (!Number.isFinite(settledMs) || nowMs - settledMs < BOOST_COLD_WINDOW_HOURS * 3600_000) {
    throw new BoostError("COLD_WINDOW", 409, "请在结算 2 小时冷静窗后再开启助力");
  }
  const { data: review } = await svc
    .from("order_reviews")
    .select("id")
    .eq("contract_id", contractId)
    .eq("reviewer_id", beneficiaryId)
    .limit(1);
  if (!review || (review as unknown[]).length === 0) {
    throw new BoostError("EVALUATION_REQUIRED", 409, "请先完成本单客观评价后再开启助力");
  }
  const terms = parseTerms(c.terms);
  const { data: providerReview } = await svc
    .from("order_reviews")
    .select("id")
    .eq("contract_id", contractId)
    .eq("reviewer_id", c.provider_id ?? "")
    .limit(1);
  const providerConfirmed =
    terms.providerTrustConfirmed === true || (!!providerReview && (providerReview as unknown[]).length > 0);
  if (!providerConfirmed) {
    throw new BoostError("PROVIDER_CONFIRM_REQUIRED", 409, "请等待服务方守信确认后再开启助力");
  }

  const targetYuan = Math.min(4999, Math.max(10, r2(Number(c.amount ?? 0) * 0.5)));
  const token = randomBytes(9).toString("base64url");
  const { data: inserted, error } = await svc
    .from("demand_boost_sessions")
    .insert({
      contract_id: contractId,
      beneficiary_id: beneficiaryId,
      token,
      target_yuan: targetYuan,
      remaining_yuan: targetYuan,
      consumed_yuan: 0,
      status: "active",
      expires_at: new Date(nowMs + BOOST_WINDOW_HOURS * 3600_000).toISOString(),
    })
    .select("*")
    .single();
  if (error || !inserted) throw new BoostError("SESSION_CREATE_FAILED", 500, "助力开启失败，请稍后重试");
  return inserted as Record<string, unknown>;
}

async function sharesHousehold(svc: Svc, a: string, b: string): Promise<boolean> {
  const [{ data: ga }, { data: gb }] = await Promise.all([
    svc.from("group_members").select("group_id").eq("user_id", a),
    svc.from("group_members").select("group_id").eq("user_id", b),
  ]);
  const setB = new Set(((gb ?? []) as Array<{ group_id?: string }>).map((r) => String(r.group_id ?? "")));
  return ((ga ?? []) as Array<{ group_id?: string }>).some((r) => setB.has(String(r.group_id ?? "")));
}

interface BoostSessionSnapshot {
  id: string; beneficiary_id: string; contract_id?: string | null;
  remaining_yuan?: number; released_yuan?: number; status?: string; expires_at?: string; consumed_yuan?: number;
}

/** 过期原子释放：优先 20261230 RPC（锁行翻 expired + remaining 全额转 released 留痕）；
 * RPC 未上库时以 remaining 快照为 CAS 版本号降级翻转（并发已改动则不覆盖）。 */
async function expireBoostSession(svc: Svc, s: BoostSessionSnapshot): Promise<void> {
  const { error } = await svc.rpc("expire_boost_session_atomic", { p_session_id: s.id });
  if (!error) return;
  if (!isMissingRpc(error, "expire_boost_session_atomic")) return; // 会话已由他方处置；时间过期事实不变
  const snapshot = Number(s.remaining_yuan ?? 0);
  const releasedTotal = r2(Number(s.released_yuan ?? 0) + snapshot);
  const withReleased = await svc
    .from("demand_boost_sessions")
    .update({ status: "expired", remaining_yuan: 0, released_yuan: releasedTotal })
    .eq("id", s.id)
    .eq("status", "active")
    .eq("remaining_yuan", snapshot)
    .select("id");
  if (!withReleased.error) return;
  await svc
    .from("demand_boost_sessions")
    .update({ status: "expired", remaining_yuan: 0 })
    .eq("id", s.id)
    .eq("status", "active")
    .eq("remaining_yuan", snapshot);
}

/** 单次助力（原子预锁）：前置拦截本单当事人与同人重复；落行+扣水位走原子 RPC 一事务完成，
 * RPC 未上库时以 remaining CAS+唯一索引降级（未命中补偿删行重试），绝不重复扣水位。 */
export async function assistBoost(svc: Svc, token: string, helperId: string, nowMs: number = Date.now()) {
  const { data: session } = await svc.from("demand_boost_sessions").select("*").eq("token", token).maybeSingle();
  const s = session as BoostSessionSnapshot | null;
  if (!s) throw new BoostError("SESSION_NOT_FOUND", 404, "助力链接已失效");
  if (s.status !== "active") throw new BoostError("SESSION_CLOSED", 409, "本单助力已结束");
  if (Date.parse(s.expires_at ?? "") <= nowMs) {
    await expireBoostSession(svc, s);
    throw new BoostError("SESSION_EXPIRED", 409, "72 小时助力窗已结束");
  }
  if (s.beneficiary_id === helperId) throw new BoostError("SELF_ASSIST_FORBIDDEN", 403, "不能给自己助力");
  if (s.contract_id) {
    const { data: party } = await svc
      .from("contracts")
      .select("provider_id, customer_id")
      .eq("id", s.contract_id)
      .maybeSingle();
    const parties = party as { provider_id?: string | null; customer_id?: string | null } | null;
    if (parties?.provider_id === helperId) {
      throw new BoostError("PROVIDER_ASSIST_FORBIDDEN", 403, "本单服务方不能给本单买家助力");
    }
    if (parties?.customer_id === helperId) {
      throw new BoostError("SELF_ASSIST_FORBIDDEN", 403, "不能给自己助力");
    }
  }
  const { data: priorAssist } = await svc
    .from("demand_boost_assists")
    .select("id")
    .eq("session_id", s.id)
    .eq("helper_id", helperId)
    .limit(1);
  if (priorAssist && (priorAssist as unknown[]).length > 0) {
    throw new BoostError("DUPLICATE_ASSIST", 409, "你已为本单助力过");
  }
  const remaining = r2(Number(s.remaining_yuan ?? 0));
  if (remaining <= 0) throw new BoostError("SESSION_FULL", 409, "本单助力额度已积满");

  const balanceYuan = await getDemandFeedbackBalanceYuan(svc);
  const valve = waterValveForBalance(balanceYuan);
  if (valve.paused) throw new BoostError("FEEDBACK_PAUSED", 409, PAUSED_MESSAGE);

  const { data: helperProfile } = await svc
    .from("profiles")
    .select("verification_status")
    .eq("id", helperId)
    .maybeSingle();
  const helperIsNewRealname = (helperProfile as { verification_status?: string } | null)?.verification_status === "approved";

  const weekOf = weekOfMs(nowMs);
  const { count: weekCount } = await svc
    .from("demand_boost_assists")
    .select("id", { count: "exact", head: true })
    .eq("helper_id", helperId)
    .eq("week_of", weekOf);
  const sameHousehold = await sharesHousehold(svc, helperId, s.beneficiary_id).catch(() => false);
  const { count: buyerSettled } = await svc
    .from("contracts")
    .select("id", { count: "exact", head: true })
    .eq("customer_id", s.beneficiary_id)
    .in("fund_status", ["SETTLED", "COMPLETED"]);
  // 此前已结算单数：含本单在内计数 −1（本单结算后必然 ≥1）
  const buyerBefore = Math.max(0, Number(buyerSettled ?? 0) - 1);

  const computed = computeBoostAssist({
    remainingYuan: remaining,
    balanceYuan,
    helperNewRealname: helperIsNewRealname,
    helperWeekAssistCount: Number(weekCount ?? 0),
    sameHousehold,
    buyerSettledOrdersBefore: buyerBefore,
    rng01: Math.random(),
  });
  if (computed.paused || computed.amountYuan <= 0) throw new BoostError("FEEDBACK_PAUSED", 409, PAUSED_MESSAGE);

  const assistRow = {
    session_id: s.id,
    helper_id: helperId,
    helper_is_new_realname: helperIsNewRealname,
    same_household: sameHousehold,
    amount_yuan: computed.amountYuan,
    crit_kind: computed.critKind,
    week_of: weekOf,
  };
  const { data: rpcData, error: rpcErr } = await svc.rpc("apply_boost_assist_atomic", {
    p_session_id: s.id,
    p_helper_id: helperId,
    p_amount_yuan: computed.amountYuan,
    p_helper_is_new_realname: helperIsNewRealname,
    p_same_household: sameHousehold,
    p_crit_kind: computed.critKind,
    p_week_of: weekOf,
  });
  if (!rpcErr) {
    const r = rpcData as {
      ok?: boolean; code?: string; remaining_yuan?: number; assist?: Record<string, unknown>;
    } | null;
    if (!r?.ok) {
      if (r?.code === "DUPLICATE_ASSIST") throw new BoostError("DUPLICATE_ASSIST", 409, "你已为本单助力过");
      if (r?.code === "SESSION_EXPIRED") throw new BoostError("SESSION_EXPIRED", 409, "72 小时助力窗已结束");
      if (r?.code === "SESSION_NOT_FOUND") throw new BoostError("SESSION_NOT_FOUND", 404, "助力链接已失效");
      if (r?.code === "INSUFFICIENT_REMAINING") throw new BoostError("SESSION_FULL", 409, "本单助力额度已积满");
      throw new BoostError("SESSION_CLOSED", 409, "本单助力已结束");
    }
    return {
      assist: (r.assist ?? assistRow) as Record<string, unknown>,
      computed,
      remainingYuan: r2(Number(r.remaining_yuan ?? remaining - computed.amountYuan)),
      balanceYuanAfter: r2(balanceYuan - computed.amountYuan),
    };
  }
  if (!isMissingRpc(rpcErr, "apply_boost_assist_atomic")) {
    throw new BoostError("ASSIST_FAILED", 500, "助力失败，请稍后重试");
  }
  // RPC 未上库降级：插行（唯一索引拦重复）→ 以 remaining 快照 CAS 扣水位，未命中补偿删行后提示重试
  const { data: assist, error } = await svc
    .from("demand_boost_assists")
    .insert(assistRow)
    .select("*")
    .single();
  if (error && isUniqueViolation(error)) throw new BoostError("DUPLICATE_ASSIST", 409, "你已为本单助力过");
  if (error || !assist) throw new BoostError("ASSIST_FAILED", 500, "助力失败，请稍后重试");
  const newRemaining = r2(remaining - computed.amountYuan);
  const { data: casUpdated } = await svc
    .from("demand_boost_sessions")
    .update({
      remaining_yuan: newRemaining,
      consumed_yuan: r2(Number(s.consumed_yuan ?? 0) + computed.amountYuan),
      ...(newRemaining <= 0 ? { status: "settled" } : {}),
    })
    .eq("id", s.id)
    .eq("status", "active")
    .eq("remaining_yuan", remaining)
    .select("id");
  if (!casUpdated || (casUpdated as unknown[]).length === 0) {
    await svc.from("demand_boost_assists").delete().eq("id", (assist as { id?: string }).id ?? "");
    throw new BoostError("ASSIST_CONFLICT", 409, "助力正在处理中，请重试");
  }
  return { assist: assist as Record<string, unknown>, computed, remainingYuan: newRemaining, balanceYuanAfter: r2(balanceYuan - computed.amountYuan) };
}

export function publicBoostSummary(session: Record<string, unknown>, balanceYuan: number) {
  const valve = waterValveForBalance(balanceYuan);
  return {
    token: session.token as string,
    targetYuan: Number(session.target_yuan ?? 0),
    remainingYuan: Number(session.remaining_yuan ?? 0),
    consumedYuan: Number(session.consumed_yuan ?? 0),
    expiresAt: session.expires_at as string,
    status: session.status as string,
    paused: valve.paused,
    valveLevel: valve.level,
    balanceYuan: Math.max(0, balanceYuan),
    message: valve.paused ? PAUSED_MESSAGE : null,
  };
}

export function newBoostTokenHint(): string {
  return createHash("sha256").update(randomBytes(6).toString("hex")).digest("hex").slice(0, 6);
}
