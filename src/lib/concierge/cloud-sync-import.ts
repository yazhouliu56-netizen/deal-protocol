/**
 * 游客本地态导入云端（仅服务端）：登录首次把浏览器本地对话幂等合并进云端三表。
 * 偏好仅在云端行尚不存在时采纳；消息按 client:{localId} 事件键去重、重复导入不增行；
 * 旁支按首条消息事件键复用已有线程，导入后由调用方重新 fetch 完整状态。
 */
import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

import {
  applyWorkspacePrefs,
  createSideThread,
  ensureMainThread,
  ensureWorkspace,
  insertMessageIdempotent,
} from "./cloud-sync";
import { buildClientMessageEventKey } from "./logic";

export interface GuestImportPayload {
  butlerName?: string;
  preferFixedProvider?: boolean;
  householdGroupId?: string | null;
  currentDraft?: unknown;
  guidedFields?: unknown;
  messages?: Array<{ id: string; role: string; content: string; action?: unknown; ts?: number }>;
  sideTopics?: Array<{ id: string; title: string; messages: Array<{ id: string; role: string; content: string; action?: unknown; ts?: number }> }>;
}

function guestRoleToCloud(role: string): "user" | "assistant" | "system_event" {
  return role === "user" ? "user" : role === "assistant" ? "assistant" : "system_event";
}

/**
 * 登录首次导入：把浏览器本地（游客或离线用户态）对话幂等合并进云端。
 * 偏好仅在云端行尚不存在时采纳（不覆盖已有云端设置）；消息按 client:{localId}
 * 事件键去重，重复导入不产生重复行；旁支按首条消息事件键复用已有线程。
 */
export async function importGuestState(userId: string, payload: GuestImportPayload, client: Svc): Promise<void> {
  const { existed } = await ensureWorkspace(client, userId);
  if (!existed) {
    await applyWorkspacePrefs(
      userId,
      {
        butlerName: payload.butlerName,
        preferFixedProvider: payload.preferFixedProvider,
        householdGroupId: payload.householdGroupId ?? null,
        currentDraft: payload.currentDraft ?? null,
        guidedFields: payload.guidedFields ?? [],
      },
      client,
    ).catch(() => {});
  }
  const main = await ensureMainThread(client, userId);

  const { data: existingKeyRows } = await client
    .from("concierge_messages")
    .select("source_event_key, thread_id")
    .eq("user_id", userId)
    .not("source_event_key", "is", null)
    .limit(1000);
  const existingKeys = new Map<string, string>();
  for (const r of (existingKeyRows ?? []) as Array<Record<string, unknown>>) {
    if (typeof r.source_event_key === "string") existingKeys.set(r.source_event_key, String(r.thread_id ?? ""));
  }

  const insertGuest = async (threadId: string, m: { id: string; role: string; content: string; action?: unknown }) => {
    const key = buildClientMessageEventKey(m.id);
    if (existingKeys.has(key)) return;
    existingKeys.set(key, threadId);
    const hasAction = !!(m.action && typeof m.action === "object");
    await insertMessageIdempotent(client, {
      userId,
      threadId,
      role: guestRoleToCloud(m.role),
      content: String(m.content ?? "").slice(0, 4000),
      cardType: hasAction ? "chat_action" : null,
      cardPayload: hasAction ? m.action : null,
      sourceEventKey: key,
    }).catch(() => {});
  };

  for (const m of (payload.messages ?? []).slice(-120)) {
    if (m && typeof m.id === "string" && typeof m.content === "string") await insertGuest(main.id, m);
  }

  for (const topic of (payload.sideTopics ?? []).slice(0, 20)) {
    if (!topic || typeof topic.id !== "string") continue;
    const topicMsgs = (topic.messages ?? []).filter((m) => m && typeof m.id === "string" && typeof m.content === "string");
    const firstKey = topicMsgs[0] ? buildClientMessageEventKey(topicMsgs[0].id) : null;
    let threadId = firstKey ? existingKeys.get(firstKey) : undefined;
    if (!threadId) {
      const created = await createSideThread(userId, { title: String(topic.title ?? "旁支小窗").slice(0, 60) }, client).catch(() => null);
      threadId = created?.id;
    }
    if (!threadId) continue;
    for (const m of topicMsgs.slice(-60)) await insertGuest(threadId, m);
  }

  return;
}
