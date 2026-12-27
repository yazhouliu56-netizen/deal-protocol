import { getServiceClient } from "@/lib/supabase-client";
import { getConfig } from "@/lib/platform/config";
import { receiveChannelFee } from "@/lib/channel-fee";
import {
  settleType1,
  type Type1SubjectivePass,
} from "@/base/money/type1-settlement";
import { writeSystemEvent } from "@/lib/chat/system-event";
import { computeWarrantyExpiresPatch } from "@/lib/warranty/core";
import { reviewUnlockPatch } from "@/lib/review/cooldown";

/**
 * 里程碑行级流转（C 全功能 M1 · 用户裁决 2026-09-23）。
 *
 * P7 只物化 PENDING 行；本模块给出行的后半生：
 * submitStageRow（服务方交验：PENDING/HELD → SUBMITTED）与
 * releaseStageRow（需求方放款：SUBMITTED/HELD → RELEASED ＋ 钱包记账）。
 * 状态口径 = 纯核 milestone-escrow 五态（行级不另起语义，只做持久化投影）。
 *
 * 钱单位：milestone_schedules.amount 为元（P7 stageAmounts 元口径）；
 * 本模块内一律 Math.round(元×100) 转分、钱包余额保留 2 位小数
 * （与 satisfaction.ts 同口径）。
 *
 * 崩溃一致性（对齐 R11 wallet_logs 对账幂等）：放款前先查账——
 * 已有本行 MILESTONE_PAYOUT 日志即只补翻行状态、不二次入账。
 * 残余窗口：双击并发同毫秒（先查后写），与既有 satisfaction 同姿态，
 * 行级 CAS 保证状态不漂、金额以日志为准可对账。
 */

export class MilestoneRowError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number, message?: string) {
    super(message ? `[${code}] ${message}` : `[${code}]`);
    this.name = "MilestoneRowError";
    this.code = code;
    this.status = status;
  }
}

type Svc = ReturnType<typeof getServiceClient>;

interface StageRow {
  id: string;
  contract_id: string;
  title: string;
  amount: number;
  step_number: number;
  status: string;
  sla_hours?: number | null;
  auto_confirm_at?: string | null;
  revision_count?: number | null;
  revision_comment?: string | null;
  revision_at?: string | null;
}

interface StageContract {
  customer_id: string;
  provider_id: string;
  dispute_status?: string | null;
  fund_status?: string | null;
  amount?: number | null;
  terms?: unknown;
}

/** 争议冻结态：OPEN / PENDING_REVIEW 期间阶段钱一律不动（M4）。 */
const DISPUTE_FROZEN = new Set(["OPEN", "PENDING_REVIEW"]);

function assertNoOpenDispute(contract: StageContract): void {
  if (contract.dispute_status != null && DISPUTE_FROZEN.has(contract.dispute_status)) {
    throw new MilestoneRowError(
      "DISPUTE_OPEN",
      409,
      `争议处理中（${contract.dispute_status}），阶段流转冻结`,
    );
  }
}

/** 3B Task4：未全款托管（HELD）不得交验/放款（fund_status 缺省的历史夹具不拦截）。 */
function assertEscrowed(contract: StageContract): void {
  if (contract.fund_status && contract.fund_status !== "HELD") {
    throw new MilestoneRowError(
      "CONTRACT_NOT_ESCROWED",
      409,
      `合同未托管（${contract.fund_status}），阶段流转冻结`,
    );
  }
}

async function loadRowAndContract(
  svc: Svc,
  rowId: string,
): Promise<{ row: StageRow; contract: StageContract }> {
  const { data: row } = await svc
    .from("milestone_schedules")
    .select("id, contract_id, title, amount, step_number, status, sla_hours, auto_confirm_at, revision_count, revision_comment, revision_at")
    .eq("id", rowId)
    .single();
  const r = row as StageRow | null;
  if (!r?.id) {
    throw new MilestoneRowError("ROW_NOT_FOUND", 404, "阶段行不存在");
  }
  const { data: contract } = await svc
    .from("contracts")
    .select("customer_id, provider_id, dispute_status, fund_status, amount, terms")
    .eq("id", r.contract_id)
    .single();
  const c = contract as StageContract | null;
  if (!c?.customer_id || !c?.provider_id) {
    throw new MilestoneRowError("CONTRACT_NOT_FOUND", 404, "关联合同不存在");
  }
  return { row: r, contract: c };
}

function toCents(yuan: number, label: string): number {
  if (!Number.isFinite(yuan) || yuan <= 0) {
    throw new MilestoneRowError("INVALID_AMOUNT", 500, `${label} 非法：${yuan}`);
  }
  return Math.round(yuan * 100);
}

async function ensureWallet(svc: Svc, providerId: string): Promise<void> {
  const { data } = await svc
    .from("provider_wallets")
    .select("provider_id")
    .eq("provider_id", providerId)
    .single();
  if (!data) {
    const { error } = await svc
      .from("provider_wallets")
      .insert({ provider_id: providerId, balance: 0 });
    if (error) throw new MilestoneRowError("WALLET_ENSURE_FAILED", 500, error.message);
  }
}

/**
 * 服务方交验：PENDING/HELD → SUBMITTED（submitted_at 落钟；sla_hours 在
 * 则立 auto_confirm_at 死线供 M4 cron）。SUBMITTED 重交验幂等直返。
 */
export async function submitStageRow(
  svc: Svc,
  rowId: string,
  callerId: string,
  nowIso: string = new Date().toISOString(),
): Promise<{ submitted: boolean; alreadySubmitted?: boolean; stepNumber: number; autoConfirmAt: string | null }> {
  if (Number.isNaN(Date.parse(nowIso))) {
    throw new MilestoneRowError("INVALID_TIMESTAMP", 400, "nowIso 非法");
  }
  const { row, contract } = await loadRowAndContract(svc, rowId);
  assertNoOpenDispute(contract);
  assertEscrowed(contract);
  if (callerId !== contract.provider_id) {
    throw new MilestoneRowError("FORBIDDEN", 403, "仅服务方可提交阶段验收");
  }
  if (row.status === "SUBMITTED") {
    return { submitted: false, alreadySubmitted: true, stepNumber: row.step_number, autoConfirmAt: null };
  }
  if (row.status !== "PENDING" && row.status !== "HELD") {
    throw new MilestoneRowError("INVALID_STATE", 409, `行状态 ${row.status} 不可交验`);
  }
  const autoConfirmAt =
    row.sla_hours != null && Number.isFinite(row.sla_hours)
      ? new Date(Date.parse(nowIso) + Number(row.sla_hours) * 3600_000).toISOString()
      : null;
  const { data: flipped, error } = await svc
    .from("milestone_schedules")
    .update({ status: "SUBMITTED", submitted_at: nowIso, auto_confirm_at: autoConfirmAt })
    .eq("id", rowId)
    .eq("status", row.status)
    .select("id");
  if (error || !flipped || (flipped as unknown[]).length === 0) {
    throw new MilestoneRowError("CONFLICT", 409, "阶段行已被并发变更，请刷新重试");
  }
  await writeSystemEvent(row.contract_id, `服务方已提交交付验收（第${row.step_number}期「${row.title}」）。`, svc);
  return { submitted: true, stepNumber: row.step_number, autoConfirmAt };
}

/**
 * 模块5 退回整改（Request Revision）：需求方对已交验期提出具体修改意见 →
 * 行回 PENDING 待重交、清自动放款倒计时、revision_count+1 留痕、通知服务方 + IM 气泡。
 * 仅 SUBMITTED 可退；争议冻结/未托管同交验口径拦截。
 */
function parseTermsObj(raw: unknown): Record<string, unknown> {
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

export async function requestRevisionRow(
  svc: Svc,
  rowId: string,
  callerId: string,
  comment: string,
  nowIso: string = new Date().toISOString(),
): Promise<{ revisionCount: number; stepNumber: number; revisionsUsed?: number; revisionsRemaining?: number | null }> {
  const trimmed = String(comment ?? "").trim().slice(0, 500);
  if (!trimmed) {
    throw new MilestoneRowError("REVISION_COMMENT_REQUIRED", 400, "请填写具体修改意见");
  }
  const { row, contract } = await loadRowAndContract(svc, rowId);
  assertNoOpenDispute(contract);
  assertEscrowed(contract);
  if (callerId !== contract.customer_id) {
    throw new MilestoneRowError("FORBIDDEN", 403, "仅需求方可退回整改");
  }
  if (row.status !== "SUBMITTED") {
    throw new MilestoneRowError("INVALID_STATE", 409, `行状态 ${row.status} 不可退回整改（须已提交待验收）`);
  }
  // 批21 纯线上免费修改轮次门：terms 快照计数，超限引导轻量增项协商（不阻断协商本身）
  const termsAtGate = parseTermsObj(contract.terms);
  const isRemoteTerms =
    termsAtGate.isRemote === true ||
    (termsAtGate.bizParams as { onlineOnly?: unknown } | null | undefined)?.onlineOnly === true;
  let revisionsUsed: number | undefined;
  let revisionsRemaining: number | null | undefined;
  if (isRemoteTerms) {
    const maxRaw = Number(termsAtGate.maxFreeRevisions);
    const maxFree = Number.isFinite(maxRaw) && maxRaw > 0 ? Math.floor(maxRaw) : 3;
    const usedRaw = Number(termsAtGate.revisionsUsed);
    const used = Number.isFinite(usedRaw) && usedRaw > 0 ? Math.floor(usedRaw) : 0;
    if (used >= maxFree) {
      throw new MilestoneRowError("REVISION_LIMIT", 409, `免费修改次数已用完（共 ${maxFree} 次），请通过轻量增项协商继续调整`);
    }
    revisionsUsed = used + 1;
    revisionsRemaining = Math.max(0, maxFree - revisionsUsed);
  }
  const nextCount = (row.revision_count ?? 0) + 1;
  const { data: flipped, error } = await svc
    .from("milestone_schedules")
    .update({
      status: "PENDING",
      submitted_at: null,
      auto_confirm_at: null,
      revision_count: nextCount,
      revision_comment: trimmed,
      revision_at: nowIso,
    })
    .eq("id", rowId)
    .eq("status", "SUBMITTED")
    .select("id");
  if (error || !flipped || (flipped as unknown[]).length === 0) {
    throw new MilestoneRowError("CONFLICT", 409, "阶段行已被并发变更，请刷新重试");
  }
  await writeSystemEvent(row.contract_id, `需求方退回第${row.step_number}期「${row.title}」要求整改：${trimmed.slice(0, 80)}`, svc);
  try {
    await svc.from("notifications").insert({
      user_id: contract.provider_id,
      title: `第${row.step_number}期被退回整改`,
      content: `买家对本期交付提出修改意见：${trimmed.slice(0, 120)}。请按意见修改后重新提交验收。`,
      type: "order",
      link_url: `/workspace/contracts/${row.contract_id}`,
      metadata: { contractId: row.contract_id, category: "order" },
    }).then(() => {}, () => {});
  } catch {
    /* 通知失败不阻断退回结论 */
  }
  // 批21 纯线上：退回成功后递减剩余免费修改次数（重读合并写回，防并发条款覆盖）
  if (revisionsUsed !== undefined) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data: fresh } = await svc.from("contracts").select("terms").eq("id", row.contract_id).maybeSingle();
      const freshRaw = (fresh as { terms?: unknown } | null)?.terms;
      const freshTerms = parseTermsObj(freshRaw);
      const merged = { ...freshTerms, revisionsUsed };
      let q = svc.from("contracts").update({ terms: JSON.stringify(merged) }).eq("id", row.contract_id);
      if (typeof freshRaw === "string") q = q.eq("terms", freshRaw);
      const { data: updated } = await q.select("id");
      if (updated && (updated as unknown[]).length > 0) break;
    }
  }
  return { revisionCount: nextCount, stepNumber: row.step_number, revisionsUsed, revisionsRemaining: revisionsRemaining ?? null };
}

/**
 * 需求方放款：SUBMITTED → RELEASED（正常验收流）/ HELD → RELEASED
 * （免验收刻意直放，skippedAcceptance 标记）。RELEASED 重放幂等直返。
 * 记账（M3 费用分摊，与 Type1/P8 同口径）：师傅实得＝本期－佣金－通道费；
 * 佣金（总额百分比逐期计提，sunset 翻转即生效）记 COMMISSION 行，
 * 通道费（本期实收通道费率）直接抵扣（Type1 同姿态，无独立行）；
 * wallet_logs MILESTONE_PAYOUT 记实得。逐期 rounding dust ≤ 期数/2 分。
 * M5 主观三勾：opts.pass 逐期套 Type1 五项方程——全勾/无评价（null）全返；
 * 未释勾进平台质管费（transactions QUALITY_FORFEIT，整单勾池罚没同口径；
 * 注意：不是退客户，退客户只走取消/争议路）。pass 非法 → INVALID_PASS。
 * 崩溃重放不双付（先查账）；残余双击窗口见文件头。
 */
export async function releaseStageRow(
  svc: Svc,
  rowId: string,
  callerId: string,
  nowIso: string = new Date().toISOString(),
  opts: { system?: boolean; pass?: Type1SubjectivePass | null } = {},
): Promise<{ released: boolean; alreadyReleased?: boolean; recovered?: boolean; amountYuan: number; providerNetYuan?: number; commissionYuan?: number; channelFeeYuan?: number; qualityFeeYuan?: number; skippedAcceptance: boolean }> {
  if (Number.isNaN(Date.parse(nowIso))) {
    throw new MilestoneRowError("INVALID_TIMESTAMP", 400, "nowIso 非法");
  }
  const { row, contract } = await loadRowAndContract(svc, rowId);
  assertNoOpenDispute(contract);
  assertEscrowed(contract);
  if (!opts.system && callerId !== contract.customer_id) {
    throw new MilestoneRowError("FORBIDDEN", 403, "仅需求方可验收放款");
  }
  if (row.status === "RELEASED") {
    return { released: false, alreadyReleased: true, amountYuan: 0, skippedAcceptance: false };
  }
  if (row.status !== "SUBMITTED" && row.status !== "HELD") {
    throw new MilestoneRowError("INVALID_STATE", 409, `行状态 ${row.status} 不可放款`);
  }
  const skippedAcceptance = row.status === "HELD";
  const amountCents = toCents(Number(row.amount), `阶段行 ${rowId} 金额`);
  const amountYuan = amountCents / 100;

  // 崩溃重放：已有本行放款日志 → 只补翻状态，不二次入账。
  const { data: paid } = await svc
    .from("wallet_logs")
    .select("id")
    .eq("order_id", row.contract_id)
    .eq("type", "milestone_payout")
    .like("description", `%${rowId}%`)
    .limit(1);
  if (paid && (paid as unknown[]).length > 0) {
    await svc
      .from("milestone_schedules")
      .update({ status: "RELEASED", confirmed_at: nowIso })
      .eq("id", rowId);
    return { released: false, alreadyReleased: true, recovered: true, amountYuan, skippedAcceptance };
  }

  // M3 费用分摊（批11 三维抽佣：优先建约快照按比例分摊，缺席对合同总额现算再分摊；
  // 无 commissionPolicy 的环境回落历史扁平率——commissionCentsForContractBase 内同口径）。
  // 批20：合同批20列（直签/家庭/双侧组织归因）独立.load，缺列回落 terms 快照标志。
  let b20AccountGroupId: string | null = null;
  let b20IsDirect = false;
  let b20DemandOrgId: string | null = null;
  let b20SupplyOrgId: string | null = null;
  let b20Buddy = false;
  let b20FeeWaiverOptOut = false;
  try {
    const { loadContractBatch20Fields } = await import("@/lib/settlement/batch20");
    const f = await loadContractBatch20Fields(svc, row.contract_id, contract.terms);
    b20AccountGroupId = f.accountGroupId;
    b20IsDirect = f.isDirectContract;
    b20DemandOrgId = f.demandPartnerOrgId;
    b20SupplyOrgId = f.supplyPartnerOrgId;
    b20Buddy = f.isZeroCommissionBuddy;
    b20FeeWaiverOptOut = f.feeWaiverOptOut;
  } catch { /* 批20列缺席按普通单 */ }
  let commissionRate = 0;
  let channelRates = { wechat: 0, alipay: 0, stripe: 0 };
  try {
    const cfg = await getConfig();
    const r = cfg.fees.commissionRate ?? 0;
    commissionRate = Number.isFinite(r) && r >= 0 && r <= 1 ? r : 0;
    channelRates = cfg.fees.channelRates ?? channelRates;
  } catch {
    /* 免费政策方向 fail-safe */
  }
  let commissionCents = Math.round(amountCents * commissionRate);
  try {
    const { commissionCentsForContractBase } = await import("@/lib/pricing/commission-resolve");
    let termsCategory: string | null = null;
    try {
      const parsed = typeof contract.terms === "string" ? JSON.parse(contract.terms) : contract.terms;
      termsCategory = (parsed as { category?: string | null } | null)?.category ?? null;
    } catch { /* 条款解析失败按类目缺席处理 */ }
    const resolved = await commissionCentsForContractBase({
      contractAmountCents: Math.round(Number(contract.amount ?? amountYuan) * 100),
      baseAmountCents: amountCents,
      contractTerms: contract.terms,
      category: termsCategory,
      isDirectContract: b20IsDirect || undefined,
      isZeroCommissionBuddy: b20Buddy || undefined,
      svc,
    });
    commissionCents = resolved.commissionCents;
  } catch {
    /* 解析器异常回落上方扁平率口径 */
  }
  // 批20 会员减免（保底钳制 5%/R3 7% + 月封顶 + 熔断 + 全家继承）→ 比例免服务费券再抵；
  // 直签禁一切补贴、自撮合屏蔽礼遇；搭子零佣金天然跳过。本路只冲减不累计（累计由 satisfaction 路统一落账）。
  try {
    const { applyCommissionBenefits } = await import("@/lib/settlement/batch20");
    let b20Category: string | null = null;
    try {
      const parsed = typeof contract.terms === "string" ? JSON.parse(contract.terms) : contract.terms;
      b20Category = (parsed as { category?: string | null } | null)?.category ?? null;
    } catch { /* 类目缺席按非高敏 */ }
    const benefits = await applyCommissionBenefits(svc, {
      providerId: contract.provider_id as string,
      demanderId: contract.customer_id as string,
      accountGroupId: b20AccountGroupId,
      isDirectContract: b20IsDirect,
      isZeroCommissionBuddy: b20Buddy,
      skipFeeWaiver: b20FeeWaiverOptOut,
      category: b20Category,
      commissionableYuan: amountYuan,
      grossCommissionCents: commissionCents,
      demandPartnerOrgId: b20DemandOrgId,
      supplyPartnerOrgId: b20SupplyOrgId,
      contractId: row.contract_id,
    });
    commissionCents = benefits.payableCommissionCents;
  } catch {
    /* 会员服务缺席零漂移 */
  }
  let channelFeeCents = 0;
  try {
    const { data: payRows } = await svc
      .from("payments")
      .select("provider, amount")
      .eq("contract_id", row.contract_id)
      .eq("status", "SUCCEEDED")
      .order("created_at", { ascending: false })
      .limit(1);
    const payRow = ((payRows ?? []) as { provider?: string; amount?: number }[])[0];
    if (payRow?.provider) {
      channelFeeCents = Math.round(
        receiveChannelFee(payRow.provider, amountYuan, channelRates).fee * 100,
      );
    }
  } catch {
    /* 通道缺席回落 0 */
  }
  if (channelFeeCents > amountCents - commissionCents) {
    throw new MilestoneRowError(
      "INVALID_FEE",
      500,
      `费用超本期：通道 ${channelFeeCents} 分＋佣金 ${commissionCents} 分 > 本期 ${amountCents} 分`,
    );
  }
  // M5 主观三勾：逐期套 Type1 五项方程（pass null＝全勾全返，既有语义零漂移）。
  const pass = opts.pass ?? null;
  if (
    pass !== null &&
    (typeof pass !== "object" ||
      typeof pass.attitude !== "boolean" ||
      typeof pass.appearance !== "boolean" ||
      typeof pass.restoration !== "boolean")
  ) {
    throw new MilestoneRowError("INVALID_PASS", 400, "pass 须为 null 或三勾布尔对象");
  }
  // P3 守恒硬锁（逐期）：实得＋质管费＋佣金＋通道费 ≡ 本期（方程内断言）。
  const settled = settleType1(amountCents, pass, channelFeeCents, { commissionRate, commissionCents });
  const providerNetCents = settled.providerNetCents;
  const qualityFeeCents = settled.qualityFeeCents;
  const providerNetYuan = providerNetCents / 100;
  const commissionYuan = commissionCents / 100;
  const channelFeeYuan = channelFeeCents / 100;
  const qualityFeeYuan = qualityFeeCents / 100;

  await ensureWallet(svc, contract.provider_id);
  const { data: w } = await svc
    .from("provider_wallets")
    .select("balance")
    .eq("provider_id", contract.provider_id)
    .single();
  const before = Number((w as { balance?: number } | null)?.balance ?? 0);
  const after = Math.round((before + providerNetYuan) * 100) / 100;
  const { error: creditError } = await svc
    .from("provider_wallets")
    .update({ balance: after, updated_at: nowIso })
    .eq("provider_id", contract.provider_id);
  if (creditError) throw new MilestoneRowError("CREDIT_FAILED", 500, creditError.message);
  const { error: logError } = await svc.from("wallet_logs").insert({
    provider_id: contract.provider_id,
    amount: providerNetYuan,
    type: "milestone_payout",
    order_id: row.contract_id,
    description: `分期放款: 合同 ${row.contract_id} 第${row.step_number}期「${row.title}」(row ${rowId})实得¥${providerNetYuan}（佣金¥${commissionYuan}/通道¥${channelFeeYuan}/质管¥${qualityFeeYuan}）`,
  });
  if (logError) throw new MilestoneRowError("LEDGER_FAILED", 500, logError.message);
  if (qualityFeeYuan > 0) {
    const { error: forfeitError } = await svc.from("transactions").insert({
      user_id: contract.provider_id,
      type: "QUALITY_FORFEIT",
      amount: -qualityFeeYuan,
      balance_before: 0,
      balance_after: 0,
      description: `分期罚没: 合同 ${row.contract_id} 第${row.step_number}期质管费¥${qualityFeeYuan}（未释勾）`,
    });
    if (forfeitError) throw new MilestoneRowError("LEDGER_FAILED", 500, forfeitError.message);
  }
  if (commissionYuan > 0) {
    const { error: commissionError } = await svc.from("transactions").insert({
      user_id: contract.provider_id,
      type: "COMMISSION",
      amount: -commissionYuan,
      balance_before: before,
      balance_after: after,
      description: `分期放款: 合同 ${row.contract_id} 第${row.step_number}期平台佣金¥${commissionYuan}`,
    });
    if (commissionError) throw new MilestoneRowError("LEDGER_FAILED", 500, commissionError.message);
  }
  // 批20 后置记账：三本账落行 + 供给团队拆账 + 培育期推广费（best-effort，失败不回滚主结算）。
  try {
    const { writeBatch20PostSettlement } = await import("@/lib/settlement/batch20");
    await writeBatch20PostSettlement(svc, {
      contractId: row.contract_id,
      demanderId: contract.customer_id as string,
      providerId: contract.provider_id as string,
      sourceType: "milestone",
      sourceId: rowId,
      payableCommissionCents: commissionCents,
      creditedNetCents: providerNetCents,
      isDirectContract: b20IsDirect,
      isZeroCommissionBuddy: b20Buddy,
      demandPartnerOrgId: b20DemandOrgId,
      supplyPartnerOrgId: b20SupplyOrgId,
    });
  } catch { /* 后置记账失败不阻断放款结论 */ }

  const { data: flipped, error } = await svc
    .from("milestone_schedules")
    .update({ status: "RELEASED", confirmed_at: nowIso })
    .eq("id", rowId)
    .eq("status", row.status)
    .select("id");
  if (error || !flipped || (flipped as unknown[]).length === 0) {
    throw new MilestoneRowError("CONFLICT", 409, "阶段行已被并发变更，账已记请核对后重试");
  }
  await writeSystemEvent(row.contract_id, `验收放款完成（第${row.step_number}期「${row.title}」实得 ¥${providerNetYuan.toFixed(2)} 已入钱包）。`, svc);
  return { released: true, amountYuan, providerNetYuan, commissionYuan, channelFeeYuan, qualityFeeYuan, skippedAcceptance };
}

export interface MilestoneSweepResult {
  autoReleased: string[];
  autoFailed: string[];
  closedTerminal: string[];
}

/**
 * 里程碑兜底扫描（M4 · cron 权威节拍调用）：
 * (i) SUBMITTED 且 auto_confirm_at 已过 → 系统自动放款（免验收语义，
 * 争议冻结行自动跳过记 hold）；(ii) 终局合同（SETTLED/CANCELLED）下
 * 未终态行（PENDING/HELD/SUBMITTED）→ REFUNDED 收敛（钱归合同级结算，
 * 此处只关状态，不断言金额）。
 */
export async function sweepMilestoneTimeouts(
  svc: Svc,
  nowIso: string = new Date().toISOString(),
): Promise<MilestoneSweepResult> {
  if (Number.isNaN(Date.parse(nowIso))) {
    throw new MilestoneRowError("INVALID_TIMESTAMP", 400, "nowIso 非法");
  }
  const out: MilestoneSweepResult = { autoReleased: [], autoFailed: [], closedTerminal: [] };

  const { data: due } = await svc
    .from("milestone_schedules")
    .select("id, contract_id")
    .eq("status", "SUBMITTED")
    .lte("auto_confirm_at", nowIso)
    .limit(200);
  for (const d of ((due ?? []) as { id: string; contract_id: string }[])) {
    try {
      const { data: c } = await svc
        .from("contracts")
        .select("customer_id")
        .eq("id", d.contract_id)
        .single();
      const customerId = (c as { customer_id?: string } | null)?.customer_id ?? "";
      const r = await releaseStageRow(svc, d.id, customerId, nowIso, { system: true });
      if (r.released) out.autoReleased.push(d.id);
    } catch (e) {
      out.autoFailed.push(`${d.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  const { data: open } = await svc
    .from("milestone_schedules")
    .select("id, contract_id")
    .in("status", ["PENDING", "HELD", "SUBMITTED"])
    .limit(500);
  const openRows = ((open ?? []) as { id: string; contract_id: string }[]);
  const cids = [...new Set(openRows.map((r) => r.contract_id))];
  if (cids.length > 0) {
    const { data: cs } = await svc
      .from("contracts")
      .select("id, fund_status")
      .in("id", cids);
    const terminal = new Set(
      ((cs ?? []) as { id: string; fund_status?: string }[])
        .filter((c) => c.fund_status === "SETTLED" || c.fund_status === "CANCELLED")
        .map((c) => c.id),
    );
    const closeIds = openRows.filter((r) => terminal.has(r.contract_id)).map((r) => r.id);
    if (closeIds.length > 0) {
      await svc
        .from("milestone_schedules")
        .update({ status: "REFUNDED" })
        .in("id", closeIds)
        .in("status", ["PENDING", "HELD", "SUBMITTED"]);
      out.closedTerminal = closeIds;
    }
  }
  return out;
}

/**
 * 终局结算（3B Task4）：全部分期行 RELEASED 后一次性收官——
 * 按 wallet_logs 实得合计落 split_records（服务方实得 + 平台余项=佣金/通道/质管
 * 合并口径），合同 fund_status → SETTLED，通知双方。逐期放款的钱包记账已在
 * releaseStageRow 完成，本函数不二次入钱包账。幂等：已 SETTLED 直返。
 */
export async function settleContractIfComplete(
  svc: Svc,
  rowIdOrContractId: string,
): Promise<{ settled: boolean; contractId?: string; providerNetYuan?: number; platformFeeYuan?: number }> {
  // 入参兼容行 id 与合同 id：先按行查合同，查不到按合同 id 直查。
  let contractId = rowIdOrContractId;
  const { data: rowHit } = await svc
    .from("milestone_schedules")
    .select("contract_id")
    .eq("id", rowIdOrContractId)
    .maybeSingle();
  if (rowHit) contractId = (rowHit as { contract_id: string }).contract_id;

  const { data: contract } = await svc
    .from("contracts")
    .select("id, customer_id, provider_id, fund_status, amount, demand_id")
    .eq("id", contractId)
    .maybeSingle();
  const c = contract as {
    id: string; customer_id: string | null; provider_id: string | null;
    fund_status: string | null; amount: number | null; demand_id: string | null;
  } | null;
  if (!c) return { settled: false };
  if (c.fund_status === "SETTLED") return { settled: false, contractId };
  if (c.fund_status !== "HELD") return { settled: false, contractId };

  const { data: rows } = await svc
    .from("milestone_schedules")
    .select("status")
    .eq("contract_id", contractId);
  const list = (rows ?? []) as Array<{ status: string }>;
  if (list.length === 0 || list.some((r) => r.status !== "RELEASED")) {
    return { settled: false, contractId };
  }

  const { data: paidLogs } = await svc
    .from("wallet_logs")
    .select("amount")
    .eq("order_id", contractId)
    .eq("type", "milestone_payout");
  const providerNetCents = ((paidLogs ?? []) as Array<{ amount: number }>).reduce(
    (sum, l) => sum + Math.round(Number(l.amount) * 100),
    0,
  );
  const totalCents = Math.round(Number(c.amount ?? 0) * 100);
  const platformCents = Math.max(0, totalCents - providerNetCents);

  const outBase = contractId.slice(0, 24);
  const splitRows = [
    ...(providerNetCents > 0
      ? [{
          split_no: `sp-${outBase}-prov`.slice(0, 32),
          order_no: contractId,
          out_order_no: `${outBase}-prov`.slice(0, 40),
          receiver_mchid: "PROVIDER",
          receiver_type: "PROVIDER",
          split_amount: providerNetCents,
          status: "SUCCESS",
          retry_count: 0,
        }]
      : []),
    ...(platformCents > 0
      ? [{
          split_no: `sp-${outBase}-plat`.slice(0, 32),
          order_no: contractId,
          out_order_no: `${outBase}-plat`.slice(0, 40),
          receiver_mchid: "PLATFORM",
          receiver_type: "PLATFORM",
          split_amount: platformCents,
          status: "SUCCESS",
          retry_count: 0,
        }]
      : []),
  ];
  if (splitRows.length > 0) {
    const { error: splitErr } = await svc.from("split_records").insert(splitRows);
    if (splitErr && !String(splitErr.message).includes("duplicate") && String(splitErr.code) !== "23505") {
      throw new MilestoneRowError("SPLIT_FAILED", 500, splitErr.message);
    }
  }

  const settledIso = new Date().toISOString();
  const { data: flipped } = await svc
    .from("contracts")
    .update({
      fund_status: "SETTLED",
      completed_at: settledIso,
      // 批15：结案权威时间戳（24h 门牌隐藏 / 48h 锁聊计时起点）
      settled_at: settledIso,
      // 批17B：质保到期落戳（terms.warrantyDays 快照天数起算，模板后改不追溯）
      ...(await computeWarrantyExpiresPatch(svc, contractId, settledIso)),
      // 批19A：评价冷静期落戳（线下+2h / 纯线上+30m，防当面强迫好评）
      ...(await reviewUnlockPatch(svc, contractId, Date.parse(settledIso), { demandId: c.demand_id })),
    })
    .eq("id", contractId)
    .eq("fund_status", "HELD")
    .select("id");
  if (!flipped || (flipped as unknown[]).length === 0) {
    return { settled: false, contractId };
  }

  const notes = [c.customer_id, c.provider_id]
    .filter((v): v is string => !!v)
    .map((user_id) => ({
      user_id,
      title: "合同已结算",
      content: "全部阶段已验收放款，合同进入已结算状态，感谢使用平台。",
      type: "contract_settled",
      link_url: `/workspace/contracts/${contractId}`,
      metadata: { contractId, category: "order" },
    }));
  if (notes.length > 0) {
    await svc.from("notifications").insert(notes).then(() => {}, () => {});
  }
  await writeSystemEvent(contractId, "全部阶段已验收放款，合同结算完成。", svc);

  // 批12 周期契约：本期结算后自动生成下一期（钩子失败不回滚本期结算结论）
  try {
    const { maybeAdvanceRecurringPlan } = await import("@/lib/recurring/plans");
    await maybeAdvanceRecurringPlan(svc, contractId);
  } catch (e) {
    console.warn("[recurring] advance after settle skipped:", e instanceof Error ? e.message : String(e));
  }

  // 批14 推荐佣金激活：买家有邀请人（profiles.referrer_id）时按平台费 10% 奖励邀请人（失败不回滚结算；settle 幂等门在函数入口防重复发放）
  try {
    const { processReferralCommission } = await import("@/lib/referral-service");
    const { data: demRow } = await svc.from("demands").select("protocol_id").eq("id", c.demand_id ?? "").maybeSingle();
    const protoId = (demRow as { protocol_id?: string | null } | null)?.protocol_id;
    if (protoId && platformCents > 0) {
      await processReferralCommission(protoId, platformCents / 100);
    }
  } catch (e) {
    console.warn("[referral] commission after settle skipped:", e instanceof Error ? e.message : String(e));
  }

  // 批19C 抵扣券自动发放（幂等防重、成本归平台、失败不回滚结算）：
  // ① 买家有邀请人且首单结案 → 双方各 ¥15 老带新解锁券；② 本单买家结案 → ¥15 复购券（14 天）
  try {
    const { grantVoucher } = await import("@/lib/membership/service");
    const customerId = c.customer_id;
    if (customerId) {
      const { data: custProf } = await svc.from("profiles").select("referrer_id").eq("id", customerId).maybeSingle();
      const referrerId = (custProf as { referrer_id?: string | null } | null)?.referrer_id ?? null;
      if (referrerId) {
        await grantVoucher(svc, customerId, "referral_unlock", `settled:${contractId}`, { peerId: referrerId }).catch(() => null);
        await grantVoucher(svc, referrerId, "referral_unlock", `settled:${contractId}`, { peerId: customerId }).catch(() => null);
      }
      await grantVoucher(svc, customerId, "repurchase_14d", `settled:${contractId}`, { peerId: c.provider_id }).catch(() => null);
    }
  } catch (e) {
    console.warn("[voucher] auto-grant after settle skipped:", e instanceof Error ? e.message : String(e));
  }

  return {
    settled: true,
    contractId,
    providerNetYuan: providerNetCents / 100,
    platformFeeYuan: platformCents / 100,
  };
}
