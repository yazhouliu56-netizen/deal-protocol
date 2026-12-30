/**
 * 投诉处置目标解析（纯函数）：
 * 被举报方 = 显式载荷 target > 合同对方（customer/provider 中非举报人一方）
 * > 协议对方（demander/provider 中非举报人一方）。
 * 举报人本人（captured_by）永远不可能成为处置对象——杜绝历史上
 * suspend/ban 误罚举报人的反向 Bug；解析不出返回 null（调用方禁止处置）。
 */
export interface ComplaintParties {
  customerId?: string | null;
  providerId?: string | null;
  demanderId?: string | null;
}

const EXPLICIT_TARGET_KEYS = [
  "target_user_id",
  "reported_user_id",
  "targetUserId",
  "reportedUserId",
  "target_id",
] as const;

function explicitTarget(payload: unknown, reporterId: string | null): string | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  for (const key of EXPLICIT_TARGET_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim() && value !== reporterId) {
      return value;
    }
  }
  return null;
}

function otherParty(candidates: Array<string | null | undefined>, reporterId: string | null): string | null {
  // 仅当举报人本身是当事人一侧时，对方唯一可定；举报人非当事方且无显式 target → 不猜（null）。
  if (!reporterId || !candidates.includes(reporterId)) return null;
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim() && candidate !== reporterId) {
      return candidate;
    }
  }
  return null;
}

export function resolveComplaintTarget(input: {
  reporterId: string | null | undefined;
  payload?: unknown;
  contractParties?: ComplaintParties | null;
  protocolParties?: ComplaintParties | null;
}): string | null {
  const reporterId = input.reporterId ?? null;
  const explicit = explicitTarget(input.payload, reporterId);
  if (explicit) return explicit;
  const fromContract = input.contractParties
    ? otherParty([input.contractParties.customerId, input.contractParties.providerId], reporterId)
    : null;
  if (fromContract) return fromContract;
  const fromProtocol = input.protocolParties
    ? otherParty([input.protocolParties.demanderId, input.protocolParties.providerId], reporterId)
    : null;
  return fromProtocol;
}
