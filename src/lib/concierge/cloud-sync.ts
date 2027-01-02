/**
 * 管家云同步层（第 2 切片，仅服务端）：以 service_role 读写 concierge_* 三表，
 * 并把订单侧最新动态（待选报价 / 待托管合同）幂等地推入用户主线对话流。
 * 六圈定位：L2 业务核心（订单事件投影）+ L3 会话理解（管家上下文）。
 * 隐私：对外卡仅含脱敏昵称与布尔资质，证件图片 URL/手机号/门牌永不进入 card_payload。
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getServiceClient } from "@/lib/supabase-client";
import { buildCandidateApprovalEventKey, buildContractPendingHeldEventKey } from "./logic";
import { collectPendingSnapshot, loadWorkspaceRow } from "./cloud-sync-snapshot";
import { importGuestState, type GuestImportPayload } from "./cloud-sync-import";
import { parseDistilledMemory } from "./memory-distiller";

export { getPendingOrderSummary } from "./cloud-sync-snapshot";
export { importGuestState, type GuestImportPayload };
import { sanitizeButlerName, type ConciergeCloudState, type ConciergeCloudThread, type ConciergePersistedState } from "./types";

type Svc = SupabaseClient;

function svcOf(svc?: Svc): Svc {
  return svc ?? getServiceClient();
}


interface WorkspaceRow {
  user_id: string;
  butler_name: string;
  prefer_fixed_provider: boolean;
  household_group_id: string | null;
  current_draft: unknown;
  guided_fields: unknown;
  distilled_memory?: unknown;
  compacted_summary?: string | null;
}

export async function ensureWorkspace(svc: Svc, userId: string): Promise<{ row: WorkspaceRow; existed: boolean }> {
  const existing = await loadWorkspaceRow(svc, userId);
  if (existing) return { row: existing, existed: true };
  const { data } = await svc
    .from("concierge_workspaces")
    .upsert({ user_id: userId, butler_name: "小肥肥", prefer_fixed_provider: true, updated_at: new Date().toISOString() }, { onConflict: "user_id" })
    .select("*")
    .single();
  return { row: data as WorkspaceRow, existed: false };
}

export async function ensureMainThread(svc: Svc, userId: string): Promise<{ id: string }> {
  const { data } = await svc
    .from("concierge_threads")
    .select("id")
    .eq("user_id", userId)
    .eq("kind", "main")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (data?.id) return { id: String(data.id) };
  const { data: created } = await svc
    .from("concierge_threads")
    .insert({ user_id: userId, kind: "main", title: "主线对话" })
    .select("id")
    .single();
  return { id: String(created?.id ?? "") };
}

async function touchThread(svc: Svc, threadId: string): Promise<void> {
  if (!threadId) return;
  await svc.from("concierge_threads").update({ updated_at: new Date().toISOString() }).eq("id", threadId).then(() => {}, () => {});
}

interface InsertMessageInput {
  userId: string;
  threadId: string;
  role: "user" | "assistant" | "system_event";
  content: string;
  cardType?: string | null;
  cardPayload?: unknown;
  sourceEventKey?: string | null;
}

/** 幂等插入：事件键已存在直接跳过（唯一索引 23505 同样吞掉），保证事件卡永不重复。 */
export async function insertMessageIdempotent(svc: Svc, input: InsertMessageInput): Promise<boolean> {
  if (!input.threadId) return false;
  if (input.sourceEventKey) {
    const { data: existing } = await svc
      .from("concierge_messages")
      .select("id")
      .eq("user_id", input.userId)
      .eq("source_event_key", input.sourceEventKey)
      .limit(1);
    if (existing && existing.length > 0) return false;
  }
  const { error } = await svc.from("concierge_messages").insert({
    user_id: input.userId,
    thread_id: input.threadId,
    role: input.role,
    content: input.content.slice(0, 4000),
    card_type: input.cardType ?? null,
    card_payload: input.cardPayload ?? null,
    source_event_key: input.sourceEventKey ?? null,
  });
  if (error) {
    if (String((error as { code?: string }).code ?? "") === "23505") return false;
    throw error;
  }
  await touchThread(svc, input.threadId);
  return true;
}


/**
 * 核心同步：把待选报价审批卡与待托管合同卡幂等推入主线（事件键去重，重复调用不重复推）。
 * 单条事件失败不拖垮整轮同步，返回本轮新插入条数。
 */
export async function syncConciergeOrderEvents(userId: string, svc?: Svc): Promise<{ inserted: number }> {
  const client = svcOf(svc);
  await ensureWorkspace(client, userId);
  const main = await ensureMainThread(client, userId);
  const snapshot = await collectPendingSnapshot(client, userId);
  let inserted = 0;

  for (const bd of snapshot.bDemands) {
    const top = bd.ranked[0];
    if (!top) continue;
    const payload = {
      demandId: bd.demandId,
      demandTitle: bd.title,
      candidates: bd.ranked.map((c) => ({
        quoteId: c.quoteId,
        providerId: c.providerId,
        displayName: c.displayName,
        avatarPreset: c.avatarPreset,
        quoteAmount: c.quoteAmount,
        verified: c.verified,
        hasPoliceClearance: c.hasPoliceClearance,
        verifiedGender: c.verifiedGender ?? null,
        creditScore: c.creditScore,
        isFixedProvider: c.isFixedProvider,
        householdServiceCount: c.householdServiceCount,
        note: c.note,
        score: c.score,
        reasons: c.reasons,
        softTags: c.softTags ?? [],
        aiSummary: c.aiSummary ?? null,
      })),
      topQuoteId: top.quoteId,
      quoteCount: bd.quoteCount,
      waitHint: bd.waitHint ?? null,
    };
    const ok = await insertMessageIdempotent(client, {
      userId,
      threadId: main.id,
      role: "system_event",
      content: `小肥肥已为您挑好人选：「${bd.title}」主推${top.displayName}（¥${top.quoteAmount}），请到主线确认拍板。`,
      cardType: "candidate_approval",
      cardPayload: payload,
      sourceEventKey: buildCandidateApprovalEventKey(bd.demandId, bd.quoteCount, top.quoteId),
    }).catch(() => false);
    if (ok) inserted += 1;
  }

  for (const contract of snapshot.contracts) {
    const ok = await insertMessageIdempotent(client, {
      userId,
      threadId: main.id,
      role: "system_event",
      content: `服务者已锁定，合同待托管付款：「${contract.demandTitle}」¥${contract.amountYuan}，请核对合同后付款。`,
      cardType: "contract_ready",
      cardPayload: { ...contract },
      sourceEventKey: buildContractPendingHeldEventKey(contract.contractId),
    }).catch(() => false);
    if (ok) inserted += 1;
  }

  return { inserted };
}


/** 完整云端状态（GET /api/concierge/state 真源；自动确保工作台行与主线存在）。 */
export async function fetchConciergeState(userId: string, svc?: Svc): Promise<ConciergeCloudState> {
  const client = svcOf(svc);
  const ws = (await ensureWorkspace(client, userId)).row;
  const main = await ensureMainThread(client, userId);

  const { data: threadRows } = await client
    .from("concierge_threads")
    .select("id, kind, title, source_demand_id, created_at, updated_at")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false })
    .limit(50);
  const { data: messageRows } = await client
    .from("concierge_messages")
    .select("id, thread_id, role, content, card_type, card_payload, source_event_key, created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: true })
    .limit(1000);

  const messages = (messageRows ?? []) as Array<Record<string, unknown>>;
  const threads: ConciergeCloudThread[] = ((threadRows ?? []) as Array<Record<string, unknown>>).map((t) => ({
    id: String(t.id),
    kind: t.kind === "side" ? "side" : "main",
    title: String(t.title ?? (t.kind === "side" ? "旁支小窗" : "主线对话")),
    sourceDemandId: t.source_demand_id ? String(t.source_demand_id) : null,
    createdAt: String(t.created_at ?? ""),
    updatedAt: String(t.updated_at ?? ""),
    messages: messages
      .filter((m) => String(m.thread_id) === String(t.id))
      .map((m) => ({
        id: String(m.id),
        threadId: String(m.thread_id),
        role: (m.role === "user" || m.role === "assistant" ? m.role : "system_event") as "user" | "assistant" | "system_event",
        content: String(m.content ?? ""),
        cardType: typeof m.card_type === "string" ? m.card_type : null,
        cardPayload: (m.card_payload ?? null) as ConciergeCloudThread["messages"][number]["cardPayload"],
        sourceEventKey: typeof m.source_event_key === "string" ? m.source_event_key : null,
        createdAt: String(m.created_at ?? ""),
      })),
  }));
  if (!threads.some((t) => t.id === main.id)) {
    threads.unshift({
      id: main.id,
      kind: "main",
      title: "主线对话",
      sourceDemandId: null,
      createdAt: "",
      updatedAt: "",
      messages: [],
    });
  }

  return {
    butlerName: sanitizeButlerName(typeof ws.butler_name === "string" ? ws.butler_name : undefined),
    preferFixedProvider: ws.prefer_fixed_provider !== false,
    householdGroupId: ws.household_group_id ? String(ws.household_group_id) : null,
    currentDraft: (ws.current_draft ?? null) as ConciergeCloudState["currentDraft"],
    guidedFields: (Array.isArray(ws.guided_fields) ? ws.guided_fields : []) as ConciergeCloudState["guidedFields"],
    mainThreadId: main.id,
    threads,
    distilledMemory: parseDistilledMemory(ws.distilled_memory),
    compactedSummary: typeof ws.compacted_summary === "string" && ws.compacted_summary.trim() ? ws.compacted_summary : null,
  };
}

export interface WorkspacePrefsInput {
  butlerName?: string;
  preferFixedProvider?: boolean;
  householdGroupId?: string | null;
  currentDraft?: unknown;
  guidedFields?: unknown;
}

export async function applyWorkspacePrefs(userId: string, prefs: WorkspacePrefsInput, svc?: Svc): Promise<void> {
  const client = svcOf(svc);
  const row: Record<string, unknown> = { user_id: userId, updated_at: new Date().toISOString() };
  if (prefs.butlerName !== undefined) row.butler_name = sanitizeButlerName(prefs.butlerName);
  if (prefs.preferFixedProvider !== undefined) row.prefer_fixed_provider = prefs.preferFixedProvider === true;
  if (prefs.householdGroupId !== undefined) row.household_group_id = prefs.householdGroupId || null;
  if (prefs.currentDraft !== undefined) row.current_draft = prefs.currentDraft ?? null;
  if (prefs.guidedFields !== undefined) row.guided_fields = Array.isArray(prefs.guidedFields) ? prefs.guidedFields : [];
  await client.from("concierge_workspaces").upsert(row, { onConflict: "user_id" });
}

export async function createSideThread(
  userId: string,
  input: { title: string; sourceDemandId?: string | null },
  svc?: Svc,
): Promise<{ id: string; kind: string; title: string; sourceDemandId: string | null }> {
  const client = svcOf(svc);
  const { data, error } = await client
    .from("concierge_threads")
    .insert({
      user_id: userId,
      kind: "side",
      title: input.title.slice(0, 60) || "旁支小窗",
      source_demand_id: input.sourceDemandId || null,
    })
    .select("id, kind, title, source_demand_id")
    .single();
  if (error) throw error;
  const row = data as Record<string, unknown>;
  return { id: String(row.id), kind: String(row.kind), title: String(row.title), sourceDemandId: row.source_demand_id ? String(row.source_demand_id) : null };
}

export async function deleteSideThread(userId: string, threadId: string, svc?: Svc): Promise<void> {
  const client = svcOf(svc);
  await client.from("concierge_threads").delete().eq("id", threadId).eq("user_id", userId).eq("kind", "side");
}

export interface AppendMessageInput {
  threadId: string;
  role: "user" | "assistant" | "system_event";
  content: string;
  cardType?: string | null;
  cardPayload?: unknown;
  sourceEventKey?: string | null;
}

export async function appendMessages(userId: string, items: AppendMessageInput[], svc?: Svc): Promise<number> {
  const client = svcOf(svc);
  if (!items.length) return 0;
  const threadIds = [...new Set(items.map((i) => i.threadId).filter(Boolean))];
  const { data: owned } = await client.from("concierge_threads").select("id").eq("user_id", userId).in("id", threadIds);
  const ownedSet = new Set(((owned ?? []) as Array<Record<string, unknown>>).map((t) => String(t.id)));
  let inserted = 0;
  for (const item of items.slice(0, 50)) {
    if (!ownedSet.has(item.threadId)) continue;
    const ok = await insertMessageIdempotent(client, { userId, ...item }).catch(() => false);
    if (ok) inserted += 1;
  }
  return inserted;
}


/** 订单事件轻触发：给需求方写站内提醒并静默同步管家事件卡，全程吞错绝不打断原链路。 */
export async function triggerConciergeForDemander(
  svc: Svc,
  demanderId: string,
  info: { kind: "quote" | "contract"; demandTitle: string; amountYuan?: number; contractId?: string },
): Promise<void> {
  try {
    const title = info.kind === "quote" ? "收到新报价" : "服务者已接单";
    const content =
      info.kind === "quote"
        ? `「${info.demandTitle}」有服务方提交了报价${info.amountYuan ? `（¥${info.amountYuan}）` : ""}，小肥肥已为您整理候选对比，去主线拍板吧。`
        : `「${info.demandTitle}」已有服务方接单并生成合同，去管家工作台核对托管付款吧。`;
    await svc
      .from("notifications")
      .insert({
        user_id: demanderId,
        title,
        content,
        type: "order",
        link_url: "/concierge",
        metadata: { category: "order", source: "concierge", contractId: info.contractId ?? null },
      })
      .then(() => {}, () => {});
  } catch {
    /* 通知失败不阻断原链路 */
  }
  try {
    await syncConciergeOrderEvents(demanderId, svc);
  } catch {
    /* 同步失败不阻断原链路，下次打开管家页时 GET 会再同步 */
  }
}

export type { ConciergePersistedState };
