import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { evidenceVisibility, isRemoteTerms, revisionAllowance } from "./core";
import { creditWalletOnce } from "@/lib/feedback/service";

type Svc = SupabaseClient;

const r2 = (n: number) => Math.round(n * 100) / 100;

export class RemoteError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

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

interface ContractLite {
  id: string;
  customer_id?: string | null;
  provider_id?: string | null;
  account_group_id?: string | null;
  amount?: number | null;
  fund_status?: string | null;
  terms?: unknown;
  paused_at?: string | null;
  auto_complete_at?: string | null;
  created_at?: string | null;
}

async function loadContract(svc: Svc, contractId: string): Promise<ContractLite> {
  const { data } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, account_group_id, amount, fund_status, terms, paused_at, auto_complete_at, created_at")
    .eq("id", contractId)
    .maybeSingle();
  const c = data as ContractLite | null;
  if (!c) throw new RemoteError("CONTRACT_NOT_FOUND", 404, "合同不存在");
  return c;
}

// ── 证据可见性（水印预览锁）──

export async function getEvidenceAccess(
  svc: Svc,
  contractId: string,
  requesterId: string,
  opts: { isAdmin?: boolean } = {},
) {
  const c = await loadContract(svc, contractId);
  const isParty = c.customer_id === requesterId || c.provider_id === requesterId;
  let isHouseholdMember = false;
  if (!isParty && !opts.isAdmin && c.account_group_id) {
    const { data: member } = await svc
      .from("group_members")
      .select("user_id")
      .eq("group_id", c.account_group_id)
      .eq("user_id", requesterId)
      .maybeSingle();
    isHouseholdMember = !!member;
  }
  if (!isParty && !isHouseholdMember && !opts.isAdmin) {
    throw new RemoteError("FORBIDDEN", 403, "仅合同当事方、家庭授权成员或管理员可访问证据");
  }
  const terms = parseTerms(c.terms) as never;
  const remote = isRemoteTerms(terms);
  const acceptedAndPaid = c.fund_status === "SETTLED" || c.fund_status === "COMPLETED";
  const vis = evidenceVisibility({ isRemote: remote, acceptedAndPaid });
  const rev = revisionAllowance(terms);
  return {
    contractId,
    isRemote: remote,
    watermarkLocked: vis.watermarkLocked,
    canDownloadOriginal: vis.canDownloadOriginal,
    mode: vis.mode,
    maxFreeRevisions: rev.maxFree,
    revisionsUsed: rev.used,
    revisionsRemaining: rev.remaining,
    paused: !!c.paused_at,
  };
}

// ── 丰田式温和安灯暂停 ──

/**
 * HELD 履约期任一方可发起暂停（填异常说明+拍照）：暂停履约计时与自动放款时钟；
 * 双方确认恢复后顺延倒计时（auto_confirm_at / auto_complete_at 按暂停时长后移）。
 */
export async function pauseOrResumeContract(
  svc: Svc,
  contractId: string,
  userId: string,
  action: "pause" | "resume",
  opts: { reason?: string; photoUrl?: string | null } = {},
) {
  const c = await loadContract(svc, contractId);
  const isParty = c.customer_id === userId || c.provider_id === userId;
  if (!isParty) throw new RemoteError("FORBIDDEN", 403, "仅合同当事双方可操作安灯暂停");
  if (c.fund_status !== "HELD") throw new RemoteError("NOT_HELD", 409, "仅托管履约中（HELD）可暂停或恢复");

  if (action === "pause") {
    if (c.paused_at) throw new RemoteError("ALREADY_PAUSED", 409, "已处于暂停中，请先恢复作业");
    const reason = String(opts.reason ?? "").trim().slice(0, 500);
    if (!reason) throw new RemoteError("REASON_REQUIRED", 400, "请填写现场异常说明");
    const nowIso = new Date().toISOString();
    const { data: ev, error } = await svc
      .from("contract_pause_events")
      .insert({
        contract_id: contractId,
        initiated_by: userId,
        reason,
        photo_url: opts.photoUrl ?? null,
        status: "paused",
        paused_at: nowIso,
      })
      .select("*")
      .single();
    if (error || !ev) throw new RemoteError("PAUSE_FAILED", 500, "暂停失败，请稍后重试");
    await svc.from("contracts").update({ paused_at: nowIso }).eq("id", contractId);
    return { paused: true, event: ev as Record<string, unknown>, pausedAt: nowIso };
  }

  // resume
  const { data: active } = await svc
    .from("contract_pause_events")
    .select("*")
    .eq("contract_id", contractId)
    .eq("status", "paused")
    .order("paused_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const ev = active as { id: string; paused_at?: string } | null;
  if (!ev || !c.paused_at) throw new RemoteError("NOT_PAUSED", 409, "当前未处于暂停中");
  const nowMs = Date.now();
  const pausedMs = Date.parse(ev.paused_at ?? c.paused_at);
  const pauseMinutes = Number.isFinite(pausedMs) ? Math.max(0, Math.floor((nowMs - pausedMs) / 60000)) : 0;
  const nowIso = new Date(nowMs).toISOString();
  await svc
    .from("contract_pause_events")
    .update({ status: "resumed", resumed_at: nowIso, pause_minutes: pauseMinutes })
    .eq("id", ev.id);
  await svc.from("contracts").update({ paused_at: null }).eq("id", contractId);
  if (pauseMinutes > 0) {
    const shiftMs = pauseMinutes * 60000;
    const { data: subs } = await svc
      .from("milestone_schedules")
      .select("id, auto_confirm_at")
      .eq("contract_id", contractId)
      .eq("status", "SUBMITTED")
      .not("auto_confirm_at", "is", null)
      .limit(50);
    for (const row of (subs ?? []) as Array<{ id: string; auto_confirm_at?: string | null }>) {
      const t = row.auto_confirm_at ? Date.parse(row.auto_confirm_at) : NaN;
      if (Number.isFinite(t)) {
        await svc
          .from("milestone_schedules")
          .update({ auto_confirm_at: new Date(t + shiftMs).toISOString() })
          .eq("id", row.id);
      }
    }
    const ac = c.auto_complete_at ? Date.parse(c.auto_complete_at) : NaN;
    if (Number.isFinite(ac)) {
      await svc
        .from("contracts")
        .update({ auto_complete_at: new Date(ac + shiftMs).toISOString() })
        .eq("id", contractId);
    }
  }
  return { paused: false, pauseMinutes, resumedAt: nowIso };
}

// ── 服务方主动小额自赔 ──

async function walletBalanceCents(svc: Svc, userId: string): Promise<number> {
  const { data } = await svc.from("provider_wallets").select("balance").eq("provider_id", userId).maybeSingle();
  return Math.round(Number((data as { balance?: number } | null)?.balance ?? 0) * 100);
}

async function setWalletCents(svc: Svc, userId: string, cents: number): Promise<void> {
  await svc
    .from("provider_wallets")
    .update({ balance: cents / 100, updated_at: new Date().toISOString() })
    .eq("provider_id", userId);
}

async function ensureWallet(svc: Svc, userId: string): Promise<void> {
  const { data } = await svc.from("provider_wallets").select("id").eq("provider_id", userId).maybeSingle();
  if (!data) await svc.from("provider_wallets").insert({ provider_id: userId, balance: 0 });
}

/**
 * 服务方在 HELD 期对自身微小失误主动赔付 ¥10~¥50 并附道歉；
 * 买家接受后：钱包余额足额即时双边转账（goodwill_compensation），不足则标记待结算扣退，
 * 且系统不产生任何违约信用扣分（creditWaived）。
 */
export async function offerGoodwill(
  svc: Svc,
  contractId: string,
  providerId: string,
  amountYuan: number,
  apology: string,
) {
  const c = await loadContract(svc, contractId);
  if (c.provider_id !== providerId) throw new RemoteError("FORBIDDEN", 403, "仅本单服务方可主动补偿");
  if (c.fund_status !== "HELD" && c.fund_status !== "SETTLED") {
    throw new RemoteError("INVALID_STATE", 409, "仅履约中或已结清单可发起主动补偿");
  }
  const amount = r2(Number(amountYuan));
  if (!(amount >= 10 && amount <= 50)) throw new RemoteError("AMOUNT_OUT_OF_RANGE", 400, "主动补偿金额须在 ¥10~¥50 之间");
  const text = String(apology ?? "").trim().slice(0, 300);
  if (!text) throw new RemoteError("APOLOGY_REQUIRED", 400, "请附一句道歉说明");
  const { data: pending } = await svc
    .from("provider_goodwill_compensations")
    .select("id")
    .eq("contract_id", contractId)
    .eq("status", "pending")
    .limit(1);
  if (pending && (pending as unknown[]).length > 0) {
    throw new RemoteError("ALREADY_PENDING", 409, "已有待确认的主动补偿，请先等待买家回应");
  }
  const { data: row, error } = await svc
    .from("provider_goodwill_compensations")
    .insert({
      contract_id: contractId,
      provider_id: providerId,
      customer_id: c.customer_id ?? "",
      amount_yuan: amount,
      apology: text,
      status: "pending",
    })
    .select("*")
    .single();
  if (error || !row) throw new RemoteError("OFFER_FAILED", 500, "补偿发起失败，请稍后重试");
  return row as Record<string, unknown>;
}

/** 22B：读本单待确认主动补偿（合同页买家双钮自隐判据；仅当事方可见，纯加法读口）。 */
export async function loadPendingGoodwill(svc: Svc, contractId: string, userId: string) {
  const c = await loadContract(svc, contractId);
  if (c.customer_id !== userId && c.provider_id !== userId) throw new RemoteError("FORBIDDEN", 403, "仅本单当事方可见主动补偿状态");
  const { data } = await svc
    .from("provider_goodwill_compensations")
    .select("id, amount_yuan, apology, status, created_at")
    .eq("contract_id", contractId)
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data ?? null) as { id: string; amount_yuan: number; apology: string; status: string; created_at: string } | null;
}

export async function respondGoodwill(svc: Svc, contractId: string, customerId: string, accept: boolean) {
  const c = await loadContract(svc, contractId);
  if (c.customer_id !== customerId) throw new RemoteError("FORBIDDEN", 403, "仅本单买家可回应主动补偿");
  const { data: pending } = await svc
    .from("provider_goodwill_compensations")
    .select("*")
    .eq("contract_id", contractId)
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const g = pending as {
    id: string; provider_id: string; customer_id: string; amount_yuan?: number;
  } | null;
  if (!g) throw new RemoteError("NO_PENDING", 404, "暂无待确认的主动补偿");
  const nowIso = new Date().toISOString();
  if (!accept) {
    await svc
      .from("provider_goodwill_compensations")
      .update({ status: "rejected", responded_at: nowIso })
      .eq("id", g.id);
    return { status: "rejected" as const, creditWaived: false, transferred: false };
  }
  const amount = Number(g.amount_yuan ?? 0);
  const cents = Math.round(amount * 100);
  await ensureWallet(svc, g.provider_id);
  await ensureWallet(svc, g.customer_id);
  const providerBefore = await walletBalanceCents(svc, g.provider_id);
  let transferred = false;
  if (providerBefore >= cents) {
    await setWalletCents(svc, g.provider_id, providerBefore - cents);
    const marker = `batch21-goodwill:${g.id}`;
    await svc.from("wallet_logs").insert([
      {
        provider_id: g.provider_id,
        amount: -amount,
        type: "goodwill_compensation",
        order_id: contractId,
        description: `主动诚意补偿支出（${marker}）：¥${amount}`,
      },
      {
        provider_id: g.customer_id,
        amount,
        type: "goodwill_compensation",
        order_id: contractId,
        description: `服务方主动诚意补偿到账（${marker}）：¥${amount}`,
      },
    ]);
    transferred = true;
  }
  await svc
    .from("provider_goodwill_compensations")
    .update({ status: "accepted", responded_at: nowIso, ...(transferred ? { transferred_at: nowIso } : {}) })
    .eq("id", g.id);
  return { status: "accepted" as const, creditWaived: true, transferred, amountYuan: amount };
}

/** 结算后置钩子（batch20 三落点调用）：未即时转账的已接受自赔在结算时从服务方钱包扣退买家。 */
export async function applyAcceptedGoodwillAtSettlement(svc: Svc, contractId: string): Promise<number> {
  try {
    const { data } = await svc
      .from("provider_goodwill_compensations")
      .select("id, provider_id, customer_id, amount_yuan, transferred_at")
      .eq("contract_id", contractId)
      .eq("status", "accepted")
      .is("transferred_at", null)
      .limit(10);
    let applied = 0;
    for (const g of (data ?? []) as Array<{ id: string; provider_id: string; customer_id: string; amount_yuan?: number }>) {
      const amount = Number(g.amount_yuan ?? 0);
      const cents = Math.round(amount * 100);
      if (cents <= 0) continue;
      await ensureWallet(svc, g.provider_id);
      const before = await walletBalanceCents(svc, g.provider_id);
      await setWalletCents(svc, g.provider_id, before - cents);
      const marker = `batch21-goodwill-settle:${g.id}`;
      await svc.from("wallet_logs").insert([
        {
          provider_id: g.provider_id,
          amount: -amount,
          type: "goodwill_compensation",
          order_id: contractId,
          description: `主动诚意补偿结算扣退（${marker}）：¥${amount}`,
        },
      ]);
      await creditWalletOnce(svc, g.customer_id, cents, {
        type: "goodwill_compensation",
        orderId: contractId,
        description: `服务方主动诚意补偿结算到账（${marker}）：¥${amount}`,
        marker,
      }).catch(() => 0);
      await svc
        .from("provider_goodwill_compensations")
        .update({ transferred_at: new Date().toISOString() })
        .eq("id", g.id);
      applied += cents;
    }
    return applied;
  } catch {
    return 0;
  }
}

// ── 标准化保险理赔证据包 ──

function maskValue(v: unknown): unknown {
  if (typeof v === "string") {
    if (/1[3-9]\d{9}/.test(v)) return v.replace(/1[3-9]\d{9}/g, (m) => `${m.slice(0, 3)}****${m.slice(-4)}`);
    if (/^\d{15,18}$/.test(v)) return `${v.slice(0, 4)}********${v.slice(-4)}`;
    if (/路|号|栋|单元|室|小区|街道/.test(v) && v.length > 6) return "详细地址已脱敏";
    return v;
  }
  if (Array.isArray(v)) return v.map(maskValue);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (/phone|mobile|id_number|password|address|location|latitude|longitude|门牌|详细地址/i.test(k)) {
        out[k] = "已脱敏";
      } else {
        out[k] = maskValue(val);
      }
    }
    return out;
  }
  return v;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * 一键导出标准化保险理赔证据包：脱敏合同条款 + 到场/履约事件 + 证据哈希存证；
 * 模拟电子保单号由合同确定性派生（OTO-INS-<合同8>-<哈希6>）。
 */
export async function buildInsurancePack(svc: Svc, contractId: string, requesterId: string, isAdmin: boolean) {
  const c = await loadContract(svc, contractId);
  if (!isAdmin && c.customer_id !== requesterId && c.provider_id !== requesterId) {
    throw new RemoteError("FORBIDDEN", 403, "仅合同当事方或管理员可导出理赔证据包");
  }
  if (c.fund_status !== "HELD" && c.fund_status !== "SETTLED" && c.fund_status !== "COMPLETED") {
    // 争议合同 fund_status 仍为 HELD 冻结口径；其余未托管状态不予导出
    throw new RemoteError("INVALID_STATE", 409, "仅已托管/质保/争议中的合同可导出理赔证据包");
  }
  const terms = maskValue(parseTerms(c.terms));
  const { data: events } = await svc
    .from("contract_events")
    .select("id, kind, content, created_at, actor_id")
    .eq("contract_id", contractId)
    .order("created_at", { ascending: true })
    .limit(200);
  const { data: evidence } = await svc
    .from("evidence_log")
    .select("*")
    .eq("contract_id", contractId)
    .order("created_at", { ascending: true })
    .limit(100);
  const evidenceHashes = ((evidence ?? []) as Array<Record<string, unknown>>).map((row, i) => ({
    index: i + 1,
    sha256: sha256(JSON.stringify(row)),
    kind: (row.kind as string) ?? (row.type as string) ?? "evidence",
    createdAt: (row.created_at as string) ?? null,
  }));
  const policyCore = sha256(`${contractId}:${c.amount ?? 0}:${c.created_at ?? ""}`).slice(0, 6).toUpperCase();
  return {
    packType: "OTO_STANDARD_INSURANCE_CLAIM_PACK_V1",
    policyNo: `OTO-INS-${contractId.slice(0, 8).toUpperCase()}-${policyCore}`,
    generatedAt: new Date().toISOString(),
    contract: {
      id: contractId,
      amountYuan: Number(c.amount ?? 0),
      fundStatus: c.fund_status ?? null,
      terms: terms as Record<string, unknown>,
    },
    events: ((events ?? []) as Array<Record<string, unknown>>).map((e) => ({
      kind: e.kind ?? null,
      content: maskValue(e.content ?? null),
      createdAt: e.created_at ?? null,
    })),
    evidenceHashes,
    packDigestSha256: sha256(JSON.stringify({ contractId, evidenceHashes })),
  };
}
