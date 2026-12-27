/**
 * 批12 行前友好改期门禁（纯函数）：
 * 仅已托管 HELD、开工前（service_stage ≤1：0 尚未开工 / 1 已接单）、
 * 成功改期次数 <2、且无待处理申请时可发起。同意后免违约金并同步刷新条款全文。
 */

export const MAX_RESCHEDULES = 2;

export interface RescheduleRequest {
  requestedBy: string;
  newStartsAt: string;
  reason: string;
  requestedAt: string;
  status: "pending" | "agreed" | "rejected";
  respondedBy?: string;
  respondedAt?: string;
  /** 批20：本次改期消耗家庭护航豁免卡（超限/临近时段路径），卡面留痕。 */
  waiverCardUsed?: boolean;
  waiverVoucherId?: string;
  waiverReason?: "over_limit" | "near_time";
}

export function parseRescheduleRequest(raw: unknown): RescheduleRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.requestedBy !== "string" || typeof r.newStartsAt !== "string") return null;
  return {
    requestedBy: r.requestedBy,
    newStartsAt: r.newStartsAt,
    reason: typeof r.reason === "string" ? r.reason : "",
    requestedAt: typeof r.requestedAt === "string" ? r.requestedAt : "",
    status: r.status === "agreed" || r.status === "rejected" ? r.status : "pending",
    respondedBy: typeof r.respondedBy === "string" ? r.respondedBy : undefined,
    respondedAt: typeof r.respondedAt === "string" ? r.respondedAt : undefined,
  };
}

export function canRequestReschedule(contract: {
  fund_status?: string | null;
  service_stage?: number | null;
  reschedule_count?: number | null;
  reschedule_request?: unknown;
}, opts?: { waiverCardAvailable?: boolean }): { ok: true } | { ok: false; code: string; reason: string } {
  if (contract.fund_status !== "HELD") {
    return { ok: false, code: "RESCHEDULE_NOT_HELD", reason: "仅已托管（HELD）的合同可协商改期" };
  }
  const stage = contract.service_stage ?? 0;
  if (stage > 1) {
    return { ok: false, code: "RESCHEDULE_ALREADY_STARTED", reason: "已出发/开工，无法行前改期；如需调整请走争议协商" };
  }
  // 批20：已改满 2 次时，持有家庭护航豁免卡（调用方已消费确认）可放行；其余门禁不变。
  if ((contract.reschedule_count ?? 0) >= MAX_RESCHEDULES && opts?.waiverCardAvailable !== true) {
    return { ok: false, code: "RESCHEDULE_LIMIT", reason: "本单已改期 2 次，达到友好改期上限" };
  }
  const pending = parseRescheduleRequest(contract.reschedule_request);
  if (pending?.status === "pending") {
    return { ok: false, code: "RESCHEDULE_PENDING", reason: "已有一条改期申请等待对方确认" };
  }
  return { ok: true };
}
