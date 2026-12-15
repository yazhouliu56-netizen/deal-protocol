/**
 * 批17B 质保纯逻辑核（无 IO 判定 + 一个结算落戳助手）：
 * - 质保天数只认合同 terms.warrantyDays 建约快照（结算时计算 warranty_expires_at 落行，后续禁读当前模板）；
 * - 返修单状态机与防刷三锁（在途≤1、累计≤2、须在质保窗内）；
 * - 名片质保履约率只认已定案单（completed / rejected_unjustified / expired_no_response），申辩中与判超范围不计。
 */
import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

export const WARRANTY_MAX_CLAIMS_PER_CONTRACT = 2;
export const WARRANTY_RESPONSE_HOURS = 48;
export const WARRANTY_REJECT_CREDIT_DELTA = -5;
export const WARRANTY_EXPIRED_CREDIT_DELTA = -3;

export type WarrantyClaimStatus =
  | "pending_response"
  | "accepted"
  | "proof_submitted"
  | "completed"
  | "rejected_unjustified"
  | "disputed_scope"
  | "closed_out_of_scope"
  | "expired_no_response";

export const WARRANTY_STATUS_LABEL: Record<WarrantyClaimStatus, string> = {
  pending_response: "待服务方响应",
  accepted: "已接受返修",
  proof_submitted: "已交验返工，待确认",
  completed: "返修完成已结案",
  rejected_unjustified: "服务方无故拒修（已处置）",
  disputed_scope: "超范围申辩中（待复核）",
  closed_out_of_scope: "复核认定超范围，已关闭",
  expired_no_response: "超时未响应（已处置）",
};

export const WARRANTY_IN_FLIGHT_STATUSES: WarrantyClaimStatus[] = [
  "pending_response",
  "accepted",
  "proof_submitted",
  "disputed_scope",
];

export function isWarrantyInFlight(status: string): boolean {
  return (WARRANTY_IN_FLIGHT_STATUSES as string[]).includes(status);
}

export function parseTermsObject(terms: unknown): Record<string, unknown> {
  if (terms && typeof terms === "object") return terms as Record<string, unknown>;
  if (typeof terms === "string" && terms) {
    try {
      const parsed = JSON.parse(terms) as unknown;
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

/** 合同快照质保天数（terms.warrantyDays；非法/缺席归 0=无质保）。 */
export function warrantyDaysFromTerms(terms: unknown): number {
  const n = Number(parseTermsObject(terms).warrantyDays);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 3650) : 0;
}

/**
 * 质保到期时刻：优先已落戳的 warranty_expires_at 列；
 * 列缺席时按 settled_at + 快照天数现算（存量兼容），天数为 0 或无结算时间回 null。
 */
export function warrantyExpiresAtIso(input: {
  terms?: unknown;
  settledAt?: string | null;
  storedExpiresAt?: string | null;
}): string | null {
  if (input.storedExpiresAt && Number.isFinite(Date.parse(input.storedExpiresAt))) {
    return input.storedExpiresAt;
  }
  const days = warrantyDaysFromTerms(input.terms);
  const settledMs = input.settledAt ? Date.parse(input.settledAt) : NaN;
  if (days <= 0 || !Number.isFinite(settledMs)) return null;
  return new Date(settledMs + days * 86_400_000).toISOString();
}

export function remainingWarrantyDays(expiresAtIso: string | null, nowMs: number = Date.now()): number {
  if (!expiresAtIso) return 0;
  const ms = Date.parse(expiresAtIso) - nowMs;
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.ceil(ms / 86_400_000);
}

export function isWithinWarranty(expiresAtIso: string | null, nowMs: number = Date.now()): boolean {
  if (!expiresAtIso) return false;
  const ms = Date.parse(expiresAtIso);
  return Number.isFinite(ms) && ms > nowMs;
}

export type ClaimCreationCheck =
  | { ok: true }
  | { ok: false; code: "WARRANTY_EXPIRED" | "WARRANTY_IN_FLIGHT" | "WARRANTY_LIMIT"; message: string };

/** 发起返修三锁判定（纯函数）：须在质保窗内 + 在途≤1 + 累计≤2。 */
export function evaluateClaimCreation(input: {
  withinWarranty: boolean;
  existingStatuses: string[];
}): ClaimCreationCheck {
  if (!input.withinWarranty) {
    return { ok: false, code: "WARRANTY_EXPIRED", message: "质保期已过或本合同无质保保障，无法发起返修" };
  }
  if (input.existingStatuses.some((s) => isWarrantyInFlight(s))) {
    return { ok: false, code: "WARRANTY_IN_FLIGHT", message: "已有在途返修单，请等本单结案后再申请" };
  }
  if (input.existingStatuses.length >= WARRANTY_MAX_CLAIMS_PER_CONTRACT) {
    return { ok: false, code: "WARRANTY_LIMIT", message: "本合同质保返修已达 2 次上限" };
  }
  return { ok: true };
}

/** 距截止剩余整小时（向上取整，负值归0；渲染期禁直调 Date.now 故收口于此）。 */
export function hoursUntilDeadline(iso: string, nowMs: number = Date.now()): number {
  const ms = Date.parse(iso) - nowMs;
  return Number.isFinite(ms) ? Math.max(0, Math.ceil(ms / 3600_000)) : 0;
}

export function isPendingResponseOverdue(claim: { status: string; response_deadline?: string | null }, nowMs: number): boolean {
  if (claim.status !== "pending_response" || !claim.response_deadline) return false;
  const ms = Date.parse(claim.response_deadline);
  return Number.isFinite(ms) && ms <= nowMs;
}

export interface WarrantyRate {
  fulfilled: number;
  breached: number;
  total: number;
  rate: number | null;
}

/** 名片质保履约率口径：仅已定案单入统计（完成 vs 认定违约），申辩中/判超范围不计。 */
export function computeWarrantyRate(statuses: string[]): WarrantyRate {
  let fulfilled = 0;
  let breached = 0;
  for (const s of statuses) {
    if (s === "completed") fulfilled++;
    else if (s === "rejected_unjustified" || s === "expired_no_response") breached++;
  }
  const total = fulfilled + breached;
  return { fulfilled, breached, total, rate: total > 0 ? Math.round((fulfilled / total) * 100) : null };
}

/**
 * 结算落戳助手：读合同 terms 快照天数计算 warranty_expires_at 补丁（已落戳/无质保回 {}）。
 * best-effort 语义由调用方决定（本函数查询失败回 {}，绝不抛）。
 */
export async function computeWarrantyExpiresPatch(
  svc: Svc,
  contractId: string,
  settledAtIso?: string,
): Promise<Record<string, string>> {
  try {
    const { data } = await svc
      .from("contracts")
      .select("terms, settled_at, warranty_expires_at")
      .eq("id", contractId)
      .maybeSingle();
    const row = data as { terms?: unknown; settled_at?: string | null; warranty_expires_at?: string | null } | null;
    if (!row || row.warranty_expires_at) return {};
    const exp = warrantyExpiresAtIso({
      terms: row.terms,
      settledAt: settledAtIso ?? row.settled_at ?? null,
    });
    return exp ? { warranty_expires_at: exp } : {};
  } catch {
    return {};
  }
}
