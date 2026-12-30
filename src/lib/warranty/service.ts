/**
 * 批17B 质保返修业务服务（¥0 隔离单：独立 warranty_claims 表，不触 demands/额度/诚意金/托管）：
 * - 发起：需求方、质保窗内、带至少1图、防刷三锁（在途≤1/累计≤2）、48h 响应期；
 * - 响应三选一：接受→交验→确认结案；无据拒绝→扣分（-5）；超范围申辩→AI 初审 + 管理员裁定（期间免扣）；
 * - 超时：cron 小时段巡检 + 页面惰性检查双路转 expired_no_response（-3）。
 * 通知/系统气泡 best-effort，绝不回滚已落状态。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { writeSystemEvent } from "@/lib/chat/system-event";
import {
  WARRANTY_EXPIRED_CREDIT_DELTA,
  WARRANTY_REJECT_CREDIT_DELTA,
  WARRANTY_RESPONSE_HOURS,
  evaluateClaimCreation,
  isPendingResponseOverdue,
  parseTermsObject,
  warrantyDaysFromTerms,
  warrantyExpiresAtIso,
  type WarrantyClaimStatus,
} from "./core";
import { enhanceWarrantyScopeAdvice } from "@/lib/ai/scope-semantic";

type Svc = SupabaseClient;

export interface WarrantyClaimRow {
  id: string;
  contract_id: string;
  customer_id: string;
  provider_id: string;
  reason: string;
  photo_urls: string[];
  status: WarrantyClaimStatus;
  provider_reply: string | null;
  provider_evidence_photos: string[];
  completion_photos: string[];
  completion_note: string | null;
  ai_review: unknown;
  admin_decision: string | null;
  decided_by: string | null;
  response_deadline: string;
  created_at: string;
  resolved_at: string | null;
}

export interface WarrantyContractLike {
  id: string;
  customer_id?: string | null;
  provider_id?: string | null;
  fund_status?: string | null;
  settled_at?: string | null;
  warranty_expires_at?: string | null;
  terms?: unknown;
  amount?: number | null;
}

export type ServiceResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string; message: string };

function err<T>(status: number, code: string, message: string): ServiceResult<T> {
  return { ok: false, status, code, message };
}

export function cleanPhotoUrls(input: unknown, max = 3): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  for (const v of input) {
    if (typeof v !== "string") continue;
    const s = v.trim();
    if (!s || s.length > 2_000_000) continue;
    if (!s.startsWith("data:image/") && !s.startsWith("https://")) continue;
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

async function notifyBestEffort(
  svc: Svc,
  rows: Array<{ user_id: string; title: string; content: string; type: string; link_url?: string; metadata?: Record<string, unknown> }>,
): Promise<void> {
  for (const row of rows) {
    try {
      await svc.from("notifications").insert({
        user_id: row.user_id,
        title: row.title,
        content: row.content,
        type: row.type,
        link_url: row.link_url ?? null,
        metadata: row.metadata ?? null,
      });
    } catch {
      /* 通知 best-effort */
    }
  }
}

/** 信用扣减（既有口径：钳 0–100 + credit_events 中性理由留痕）。失败不抛。 */
export async function deductWarrantyCredit(svc: Svc, userId: string, delta: number, reason: string): Promise<void> {
  try {
    const { data: prof } = await svc.from("profiles").select("credit_score").eq("id", userId).maybeSingle();
    const before = Number((prof as { credit_score?: number } | null)?.credit_score ?? 100);
    const boosted = Math.min(100, Math.max(0, before + delta));
    const applied = Math.round((boosted - before) * 100) / 100;
    await svc.from("profiles").update({ credit_score: boosted }).eq("id", userId);
    await svc
      .from("credit_events")
      .insert({
        user_id: userId,
        dimension: "warranty",
        delta: applied,
        previous_score: before,
        new_score: boosted,
        reason,
        category: "warranty",
      })
      .then(() => {}, () => {});
  } catch {
    /* 扣分失败留痕优先于抛错（状态已落定） */
  }
}

export function contractWarrantyExpiresAt(c: WarrantyContractLike): string | null {
  return warrantyExpiresAtIso({
    terms: c.terms,
    settledAt: c.settled_at ?? null,
    storedExpiresAt: c.warranty_expires_at ?? null,
  });
}

async function loadClaim(svc: Svc, claimId: string): Promise<WarrantyClaimRow | null> {
  const { data } = await svc.from("warranty_claims").select("*").eq("id", claimId).maybeSingle();
  return (data as WarrantyClaimRow | null) ?? null;
}

/** 惰性过期：pending 且过 48h 截止 → CAS 转 expired_no_response + 扣分 + 通知。返回是否翻转。 */
export async function expireClaimIfOverdue(svc: Svc, claim: WarrantyClaimRow, nowMs: number = Date.now()): Promise<boolean> {
  if (!isPendingResponseOverdue(claim, nowMs)) return false;
  const nowIso = new Date(nowMs).toISOString();
  const { data: flipped } = await svc
    .from("warranty_claims")
    .update({ status: "expired_no_response", resolved_at: nowIso })
    .eq("id", claim.id)
    .eq("status", "pending_response")
    .select("id");
  if (!flipped || (flipped as unknown[]).length === 0) return false;
  await deductWarrantyCredit(svc, claim.provider_id, WARRANTY_EXPIRED_CREDIT_DELTA, "质保响应超时（违约处置）");
  await notifyBestEffort(svc, [
    {
      user_id: claim.provider_id,
      title: "质保返修超时未响应",
      content: "您有一张质保返修单在 48 小时内未响应，已记录为质保违约并扣减信用分。",
      type: "warranty_expired",
      link_url: `/workspace/contracts/${claim.contract_id}`,
      metadata: { contractId: claim.contract_id, claimId: claim.id, category: "warranty" },
    },
    {
      user_id: claim.customer_id,
      title: "质保返修超时处置通知",
      content: "服务方在 48 小时响应期内未回应，平台已记录其质保违约；可继续在合同页查看处置结果。",
      type: "warranty_expired",
      link_url: `/workspace/contracts/${claim.contract_id}`,
      metadata: { contractId: claim.contract_id, claimId: claim.id, category: "warranty" },
    },
  ]);
  await writeSystemEvent(claim.contract_id, "质保返修申请超时未响应，已记录为质保违约。", svc);
  return true;
}

/** cron 小时段巡检：批量过期 pending 超时单。 */
export async function sweepExpiredWarrantyClaims(svc: Svc, now: Date = new Date()): Promise<number> {
  const { data } = await svc
    .from("warranty_claims")
    .select("*")
    .eq("status", "pending_response")
    .lte("response_deadline", now.toISOString())
    .limit(100);
  let flipped = 0;
  for (const claim of (data ?? []) as WarrantyClaimRow[]) {
    if (await expireClaimIfOverdue(svc, claim, now.getTime())) flipped++;
  }
  return flipped;
}

async function lazyExpireForContract(svc: Svc, contractId: string): Promise<void> {
  try {
    const { data } = await svc
      .from("warranty_claims")
      .select("*")
      .eq("contract_id", contractId)
      .eq("status", "pending_response")
      .limit(5);
    for (const claim of (data ?? []) as WarrantyClaimRow[]) {
      await expireClaimIfOverdue(svc, claim);
    }
  } catch {
    /* 惰性检查失败不阻断列表读取 */
  }
}

export async function listClaimsForContract(svc: Svc, contractId: string): Promise<WarrantyClaimRow[]> {
  await lazyExpireForContract(svc, contractId);
  const { data } = await svc
    .from("warranty_claims")
    .select("*")
    .eq("contract_id", contractId)
    .order("created_at", { ascending: false });
  return (data ?? []) as WarrantyClaimRow[];
}

export async function createWarrantyClaim(
  svc: Svc,
  input: { contract: WarrantyContractLike; userId: string; reason: string; photoUrls: unknown },
): Promise<ServiceResult<WarrantyClaimRow>> {
  const c = input.contract;
  if (c.customer_id !== input.userId) return err(403, "NOT_CUSTOMER", "仅原合同需求方可在质保期内发起返修");
  if (c.fund_status !== "SETTLED") return err(409, "NOT_SETTLED", "合同尚未结算，暂无质保期");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (reason.length < 4) return err(400, "REASON_REQUIRED", "请填写具体问题描述（至少 4 个字）");
  const photos = cleanPhotoUrls(input.photoUrls);
  if (photos.length === 0) return err(400, "PHOTO_REQUIRED", "返修申请必须附至少 1 张问题照片");
  if (!c.provider_id) return err(409, "NO_PROVIDER", "原合同无服务方，无法发起返修");

  await lazyExpireForContract(svc, c.id);
  const { data: existing } = await svc
    .from("warranty_claims")
    .select("status")
    .eq("contract_id", c.id)
    .order("created_at", { ascending: true });
  const expiresAt = contractWarrantyExpiresAt(c);
  const gate = evaluateClaimCreation({
    withinWarranty: warrantyDaysFromTerms(c.terms) > 0 && expiresAt != null && Date.parse(expiresAt) > Date.now(),
    existingStatuses: ((existing ?? []) as Array<{ status: string }>).map((r) => r.status),
  });
  if (!gate.ok) return err(409, gate.code, gate.message);

  const deadline = new Date(Date.now() + WARRANTY_RESPONSE_HOURS * 3600_000).toISOString();
  const { data: inserted, error } = await svc
    .from("warranty_claims")
    .insert({
      contract_id: c.id,
      customer_id: c.customer_id,
      provider_id: c.provider_id,
      reason,
      photo_urls: photos,
      status: "pending_response",
      response_deadline: deadline,
    })
    .select("*")
    .single();
  if (error || !inserted) return err(500, "CLAIM_INSERT_FAILED", error?.message ?? "返修单创建失败，请重试");
  const claim = inserted as WarrantyClaimRow;
  await notifyBestEffort(svc, [
    {
      user_id: claim.provider_id,
      title: "质保返修待响应（48 小时内）",
      content: "买家在质保期内发起了返修申请，请在 48 小时内进入合同页响应（接受返修 / 申辩超范围）。",
      type: "warranty_claim_created",
      link_url: `/workspace/contracts/${c.id}`,
      metadata: { contractId: c.id, claimId: claim.id, category: "warranty" },
    },
  ]);
  await writeSystemEvent(c.id, "买家已发起质保返修申请，服务方请在 48 小时内响应。", svc);
  return { ok: true, data: claim };
}

export type WarrantyRespondAction = "accept" | "reject_unjustified" | "dispute_scope";

export async function respondToClaim(
  svc: Svc,
  input: {
    claimId: string;
    userId: string;
    action: WarrantyRespondAction;
    reason?: unknown;
    evidencePhotos?: unknown;
  },
): Promise<ServiceResult<WarrantyClaimRow>> {
  const claim = await loadClaim(svc, input.claimId);
  if (!claim) return err(404, "CLAIM_NOT_FOUND", "返修单不存在");
  if (claim.provider_id !== input.userId) return err(403, "NOT_PROVIDER", "仅原服务方可以响应返修单");
  await expireClaimIfOverdue(svc, claim);
  const fresh = (await loadClaim(svc, input.claimId)) ?? claim;
  if (fresh.status !== "pending_response") return err(409, "CLAIM_NOT_PENDING", "该返修单已不可响应（状态已变更）");

  const link = `/workspace/contracts/${claim.contract_id}`;

  if (input.action === "accept") {
    const { data } = await svc
      .from("warranty_claims")
      .update({ status: "accepted", provider_reply: String(input.reason ?? "").trim().slice(0, 500) || null })
      .eq("id", claim.id)
      .eq("status", "pending_response")
      .select("*")
      .maybeSingle();
    if (!data) return err(409, "CLAIM_NOT_PENDING", "该返修单状态已变更，请刷新");
    await notifyBestEffort(svc, [
      { user_id: claim.customer_id, title: "服务方已接受质保返修", content: "服务方已接受返修申请，将按约定完成返工并交验。", type: "warranty_accepted", link_url: link, metadata: { contractId: claim.contract_id, claimId: claim.id, category: "warranty" } },
    ]);
    await writeSystemEvent(claim.contract_id, "服务方已接受质保返修申请。", svc);
    return { ok: true, data: data as WarrantyClaimRow };
  }

  if (input.action === "reject_unjustified") {
    const nowIso = new Date().toISOString();
    const { data } = await svc
      .from("warranty_claims")
      .update({
        status: "rejected_unjustified",
        resolved_at: nowIso,
        provider_reply: String(input.reason ?? "").trim().slice(0, 500) || null,
      })
      .eq("id", claim.id)
      .eq("status", "pending_response")
      .select("*")
      .maybeSingle();
    if (!data) return err(409, "CLAIM_NOT_PENDING", "该返修单状态已变更，请刷新");
    await deductWarrantyCredit(svc, claim.provider_id, WARRANTY_REJECT_CREDIT_DELTA, "质保期内拒绝返修（违约处置）");
    // 批19C 安抚券：无理拒保落定 → 买家自动得 ¥10（幂等、平台贴补）
    try {
      const { grantVoucher } = await import("@/lib/membership/service");
      await grantVoucher(svc, claim.customer_id, "service_recovery", `warranty-reject:${claim.id}`, { peerId: claim.provider_id });
    } catch {
      /* 安抚券失败不回滚违约处置 */
    }
    await notifyBestEffort(svc, [
      { user_id: claim.customer_id, title: "服务方拒绝质保返修处置通知", content: "服务方在质保期内无正当依据拒绝返修，平台已记录其质保违约并扣减信用分。", type: "warranty_rejected", link_url: link, metadata: { contractId: claim.contract_id, claimId: claim.id, category: "warranty" } },
    ]);
    await writeSystemEvent(claim.contract_id, "服务方拒绝质保返修，已记录为质保违约。", svc);
    return { ok: true, data: data as WarrantyClaimRow };
  }

  // dispute_scope：必须有具体原因 + 至少1张证据图；申辩期间免扣分，AI 初审落 ai_review 后进管理员复核队列
  const reasonText = String(input.reason ?? "").trim().slice(0, 500);
  if (reasonText.length < 6) return err(400, "DISPUTE_REASON_REQUIRED", "申辩须填写具体原因（至少 6 个字，说明为何超出原合同范围）");
  const evidence = cleanPhotoUrls(input.evidencePhotos);
  if (evidence.length === 0) return err(400, "DISPUTE_PHOTO_REQUIRED", "超范围申辩必须附至少 1 张现场/比对照片证据");

  let contractCategory: string | null = null;
  try {
    const { data: ctr } = await svc.from("contracts").select("terms").eq("id", claim.contract_id).maybeSingle();
    const t = parseTermsObject((ctr as { terms?: unknown } | null)?.terms);
    contractCategory = typeof t.category === "string" ? t.category : null;
  } catch {
    contractCategory = null;
  }
  // 4B：纯函数定档 + 中档语义增强（无模型/超时由包装器秒回纯函数，绝不阻断申辩落单）
  const advice = await enhanceWarrantyScopeAdvice({
    contractCategory,
    claimReason: claim.reason,
    providerReason: reasonText,
    customerPhotoCount: Array.isArray(claim.photo_urls) ? claim.photo_urls.length : 0,
    providerPhotoCount: evidence.length,
  });

  const { data } = await svc
    .from("warranty_claims")
    .update({
      status: "disputed_scope",
      provider_reply: reasonText,
      provider_evidence_photos: evidence,
      ai_review: advice,
    })
    .eq("id", claim.id)
    .eq("status", "pending_response")
    .select("*")
    .maybeSingle();
  if (!data) return err(409, "CLAIM_NOT_PENDING", "该返修单状态已变更，请刷新");

  await notifyBestEffort(svc, [
    { user_id: claim.customer_id, title: "服务方申辩超范围（复核中）", content: "服务方认为该问题超出原合同范围并已提交证据，平台复核中；复核期间不扣服务方分，请稍候。", type: "warranty_disputed", link_url: link, metadata: { contractId: claim.contract_id, claimId: claim.id, category: "warranty" } },
  ]);
  try {
    const { data: admins } = await svc.from("profiles").select("id").eq("role", "admin").limit(5);
    await notifyBestEffort(
      svc,
      ((admins ?? []) as Array<{ id: string }>).map((a) => ({
        user_id: a.id,
        title: "质保超范围申辩待复核",
        content: `返修单 ${claim.id.slice(0, 8)} 进入超范围申辩复核（AI 初审建议：${advice.recommendation}），请在后台裁定。`,
        type: "warranty_review_pending",
        link_url: "/admin/disputes",
        metadata: { contractId: claim.contract_id, claimId: claim.id, category: "warranty" },
      })),
    );
  } catch {
    /* 管理员通知失败不阻断申辩落单，复核队列仍可查 */
  }
  await writeSystemEvent(claim.contract_id, "服务方已提交超范围申辩，平台复核中（期间不扣分）。", svc);
  return { ok: true, data: data as WarrantyClaimRow };
}

export async function submitClaimProof(
  svc: Svc,
  input: { claimId: string; userId: string; photos: unknown; note?: unknown },
): Promise<ServiceResult<WarrantyClaimRow>> {
  const claim = await loadClaim(svc, input.claimId);
  if (!claim) return err(404, "CLAIM_NOT_FOUND", "返修单不存在");
  if (claim.provider_id !== input.userId) return err(403, "NOT_PROVIDER", "仅原服务方可以提交返修交验");
  const photos = cleanPhotoUrls(input.photos);
  if (photos.length === 0) return err(400, "PHOTO_REQUIRED", "返修交验必须附至少 1 张完工照片");
  const { data } = await svc
    .from("warranty_claims")
    .update({
      status: "proof_submitted",
      completion_photos: photos,
      completion_note: String(input.note ?? "").trim().slice(0, 500) || null,
    })
    .eq("id", claim.id)
    .eq("status", "accepted")
    .select("*")
    .maybeSingle();
  if (!data) return err(409, "CLAIM_NOT_ACCEPTED", "该返修单不在已接受状态，无法提交交验");
  await notifyBestEffort(svc, [
    { user_id: claim.customer_id, title: "返修已交验待确认", content: "服务方已提交返修完工照片，请查看后确认是否合格。", type: "warranty_proof", link_url: `/workspace/contracts/${claim.contract_id}`, metadata: { contractId: claim.contract_id, claimId: claim.id, category: "warranty" } },
  ]);
  return { ok: true, data: data as WarrantyClaimRow };
}

export async function confirmClaimCompletion(
  svc: Svc,
  input: { claimId: string; userId: string },
): Promise<ServiceResult<WarrantyClaimRow>> {
  const claim = await loadClaim(svc, input.claimId);
  if (!claim) return err(404, "CLAIM_NOT_FOUND", "返修单不存在");
  if (claim.customer_id !== input.userId) return err(403, "NOT_CUSTOMER", "仅原需求方可以确认返修合格");
  const { data } = await svc
    .from("warranty_claims")
    .update({ status: "completed", resolved_at: new Date().toISOString() })
    .eq("id", claim.id)
    .eq("status", "proof_submitted")
    .select("*")
    .maybeSingle();
  if (!data) return err(409, "CLAIM_NOT_PROOF", "该返修单尚未交验，无法确认结案");
  await notifyBestEffort(svc, [
    { user_id: claim.provider_id, title: "返修已确认结案", content: "需求方已确认返修合格，本次质保返修正式结案。", type: "warranty_completed", link_url: `/workspace/contracts/${claim.contract_id}`, metadata: { contractId: claim.contract_id, claimId: claim.id, category: "warranty" } },
  ]);
  await writeSystemEvent(claim.contract_id, "质保返修已确认合格并结案。", svc);
  return { ok: true, data: data as WarrantyClaimRow };
}

export async function decideDisputedClaim(
  svc: Svc,
  input: { claimId: string; adminId: string; decision: "uphold_scope" | "in_warranty" },
): Promise<ServiceResult<WarrantyClaimRow>> {
  const claim = await loadClaim(svc, input.claimId);
  if (!claim) return err(404, "CLAIM_NOT_FOUND", "返修单不存在");
  if (claim.status !== "disputed_scope") return err(409, "CLAIM_NOT_DISPUTED", "该返修单不在申辩复核中");
  const nowIso = new Date().toISOString();
  const link = `/workspace/contracts/${claim.contract_id}`;
  if (input.decision === "uphold_scope") {
    const { data } = await svc
      .from("warranty_claims")
      .update({ status: "closed_out_of_scope", admin_decision: "uphold_scope", decided_by: input.adminId, resolved_at: nowIso })
      .eq("id", claim.id)
      .eq("status", "disputed_scope")
      .select("*")
      .maybeSingle();
    if (!data) return err(409, "CLAIM_NOT_DISPUTED", "该返修单状态已变更");
    await notifyBestEffort(svc, [
      { user_id: claim.customer_id, title: "质保复核结果：超出原合同范围", content: "复核认定该问题不属于原合同质保范围，本单已关闭且不扣服务方分；如需另行付费维修可重新协商发单。", type: "warranty_decided", link_url: link, metadata: { contractId: claim.contract_id, claimId: claim.id, category: "warranty" } },
      { user_id: claim.provider_id, title: "质保申辩成立（免扣分）", content: "复核支持您的超范围申辩，本单已关闭，不记违约。", type: "warranty_decided", link_url: link, metadata: { contractId: claim.contract_id, claimId: claim.id, category: "warranty" } },
    ]);
    await writeSystemEvent(claim.contract_id, "质保申辩复核认定超出原合同范围，本单关闭（免扣分）。", svc);
    return { ok: true, data: data as WarrantyClaimRow };
  }
  const { data } = await svc
    .from("warranty_claims")
    .update({ status: "rejected_unjustified", admin_decision: "in_warranty", decided_by: input.adminId, resolved_at: nowIso })
    .eq("id", claim.id)
    .eq("status", "disputed_scope")
    .select("*")
    .maybeSingle();
  if (!data) return err(409, "CLAIM_NOT_DISPUTED", "该返修单状态已变更");
  await deductWarrantyCredit(svc, claim.provider_id, WARRANTY_REJECT_CREDIT_DELTA, "质保期内拒绝返修（违约处置）");
  await notifyBestEffort(svc, [
    { user_id: claim.customer_id, title: "质保复核结果：属质保范围", content: "复核认定该问题属于原合同质保范围，服务方拒绝返修已记为质保违约并扣减信用分。", type: "warranty_decided", link_url: link, metadata: { contractId: claim.contract_id, claimId: claim.id, category: "warranty" } },
    { user_id: claim.provider_id, title: "质保复核认定属质保范围", content: "您的超范围申辩未被支持，已按质保违约处置并扣减信用分。", type: "warranty_decided", link_url: link, metadata: { contractId: claim.contract_id, claimId: claim.id, category: "warranty" } },
  ]);
  await writeSystemEvent(claim.contract_id, "质保申辩复核认定属质保范围，已按拒保违约处置。", svc);
  return { ok: true, data: data as WarrantyClaimRow };
}
