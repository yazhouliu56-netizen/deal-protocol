/**
 * 管家工作台云消息转换工具（自 ConciergeWorkspace 拆出）：云消息行 <-> 本地消息、
 * 静默刷新合并与云状态拉取。纯转换 + fetch 拉取，供 useConciergeWorkspace 复用。
 */
import type {
  CandidateApprovalPayload,
  ConciergeActionPayload,
  ConciergeCloudMessage,
  ConciergeCloudState,
  ConciergeMessage,
  ContractReadyPayload,
  GoalDueProposalPayload,
} from "./types";

export function newId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 云端消息 → 本地消息：client: 前缀事件键还原本地 id（刷新去重），后台事件卡转本地 action。 */
export function convertCloudMessage(m: ConciergeCloudMessage): ConciergeMessage {
  let action: ConciergeActionPayload | null = null;
  if (m.cardType === "candidate_approval" && m.cardPayload) {
    action = { candidateApproval: m.cardPayload as CandidateApprovalPayload };
  } else if (m.cardType === "contract_ready" && m.cardPayload) {
    action = { contractReady: m.cardPayload as ContractReadyPayload };
  } else if (m.cardType === "goal_due_proposal" && m.cardPayload) {
    action = { goalDueProposal: m.cardPayload as GoalDueProposalPayload };
  } else if (m.cardPayload && typeof m.cardPayload === "object") {
    action = m.cardPayload as ConciergeActionPayload;
  }
  // 带卡片负载的后台事件按 assistant 气泡渲染（否则 system 分支只显文本、卡片不可达）；
  // 纯文本系统消息（旁支结论带回等）保持 system 居中样式。
  const role = m.role === "system_event" ? (action ? "assistant" : "system") : m.role;
  const clientId = m.sourceEventKey?.startsWith("client:") ? m.sourceEventKey.slice(7) : null;
  return { id: clientId || `cloud:${m.id}`, role, content: m.content, ts: Date.parse(m.createdAt) || 0, action };
}

/** 静默刷新合并：按 id 去重（本地补 action），整体按时间升序，绝不删本地消息。 */
export function mergeCloudMessages(local: ConciergeMessage[], incoming: ConciergeMessage[]): ConciergeMessage[] {
  const byId = new Map(local.map((m) => [m.id, m]));
  for (const m of incoming) {
    const existing = byId.get(m.id);
    if (!existing) byId.set(m.id, m);
    else if (!existing.action && m.action) byId.set(m.id, { ...existing, action: m.action });
  }
  return [...byId.values()].sort((a, b) => a.ts - b.ts);
}

export async function fetchCloudState(): Promise<ConciergeCloudState | null> {
  const res = await fetch("/api/concierge/state", { cache: "no-store" });
  if (!res.ok) return null;
  const j = (await res.json().catch(() => null)) as { state?: ConciergeCloudState } | null;
  return j?.state ?? null;
}
