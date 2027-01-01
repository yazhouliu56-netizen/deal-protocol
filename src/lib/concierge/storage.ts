/**
 * 管家本地持久化（用户/游客隔离）：按 userId || "guest" 分键存主对话流、
 * 旁支小窗、当前草稿与管家昵称；登录后把游客态平滑迁入用户键。
 * 全部访问走可注入适配器，SSR/单测无 localStorage 时安全回落空态。
 */
import { emptyDraft, normalizeDraft, type TalkDraft } from "@/base/order/publish-draft";
import type { ConciergeMessage, ConciergePersistedState, SideTopic } from "./types";
import { DEFAULT_BUTLER_NAME, sanitizeButlerName } from "./types";
import type { GuidedField } from "@/base/order/publish-draft";

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const MAX_MESSAGES = 120;
export const MAX_SIDE_TOPICS = 20;
export const MAX_SIDE_MESSAGES = 60;

export function scopeKeyFor(userId?: string | null): string {
  const id = typeof userId === "string" ? userId.trim() : "";
  return `concierge:v1:${id || "guest"}`;
}

export function trimMessages<T extends { id: string; content: string }>(messages: T[], max = MAX_MESSAGES): T[] {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m) => m && typeof m.id === "string" && typeof m.content === "string")
    .slice(-Math.max(0, max));
}

export function trimSideTopics(topics: SideTopic[], max = MAX_SIDE_TOPICS): SideTopic[] {
  if (!Array.isArray(topics)) return [];
  return topics
    .filter((t) => t && typeof t.id === "string" && Array.isArray(t.messages))
    .slice(-Math.max(0, max))
    .map((t) => ({ ...t, messages: trimMessages(t.messages, MAX_SIDE_MESSAGES) as ConciergeMessage[] }));
}

export function defaultPersistedState(): ConciergePersistedState {
  return {
    version: 1,
    butlerName: DEFAULT_BUTLER_NAME,
    messages: [],
    sideTopics: [],
    currentDraft: emptyDraft(),
    guidedFields: [],
    householdGroupId: null,
    preferFixedProvider: true,
    mainThreadId: null,
  };
}

/** 本地态是否有可合并内容（登录导入判定：消息/话题/草稿类目/改名任一非默认）。 */
export function hasPersistedContent(st: ConciergePersistedState | null | undefined): boolean {
  if (!st) return false;
  return (
    st.messages.length > 0 ||
    st.sideTopics.length > 0 ||
    st.currentDraft.category.trim().length > 0 ||
    st.butlerName !== DEFAULT_BUTLER_NAME
  );
}

/** 防御式归一化：任何历史脏数据一律回落默认空态，绝不抛。 */
export function normalizePersistedState(raw: unknown): ConciergePersistedState {
  const base = defaultPersistedState();
  if (!raw || typeof raw !== "object") return base;
  const obj = raw as Record<string, unknown>;
  const messages = trimMessages((Array.isArray(obj.messages) ? obj.messages : []) as ConciergeMessage[]);
  const sideTopics = trimSideTopics((Array.isArray(obj.sideTopics) ? obj.sideTopics : []) as SideTopic[]);
  const draft: TalkDraft = (() => {
    try {
      return normalizeDraft(obj.currentDraft ?? emptyDraft());
    } catch {
      return emptyDraft();
    }
  })();
  return {
    version: 1,
    butlerName: sanitizeButlerName(obj.butlerName),
    messages: messages.filter((m) => m.role === "user" || m.role === "assistant" || m.role === "system") as ConciergeMessage[],
    sideTopics,
    currentDraft: draft,
    guidedFields: (Array.isArray(obj.guidedFields) ? obj.guidedFields : []) as GuidedField[],
    householdGroupId: typeof obj.householdGroupId === "string" && obj.householdGroupId ? obj.householdGroupId : null,
    preferFixedProvider: obj.preferFixedProvider !== false,
    mainThreadId: typeof obj.mainThreadId === "string" && obj.mainThreadId ? obj.mainThreadId : null,
  };
}

function defaultStorage(): KeyValueStorage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadState(userId?: string | null, storage: KeyValueStorage | null = defaultStorage()): ConciergePersistedState | null {
  if (!storage) return null;
  try {
    const rawText = storage.getItem(scopeKeyFor(userId));
    if (!rawText) return null;
    return normalizePersistedState(JSON.parse(rawText) as unknown);
  } catch {
    return null;
  }
}

function writeState(userId: string | null | undefined, state: ConciergePersistedState, storage: KeyValueStorage): boolean {
  try {
    storage.setItem(scopeKeyFor(userId), JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function saveState(
  userId: string | null | undefined,
  state: ConciergePersistedState,
  storage: KeyValueStorage | null = defaultStorage(),
): boolean {
  if (!storage) return false;
  const normalized: ConciergePersistedState = {
    ...state,
    messages: trimMessages(state.messages),
    sideTopics: trimSideTopics(state.sideTopics),
  };
  if (writeState(userId, normalized, storage)) return true;
  // 超配额回落：再裁剪一轮后重试一次，仍失败则放弃本次落盘（不阻断对话）。
  const shrunk: ConciergePersistedState = {
    ...normalized,
    messages: trimMessages(normalized.messages, 40),
    sideTopics: trimSideTopics(normalized.sideTopics, 5),
  };
  return writeState(userId, shrunk, storage);
}

export function clearState(userId?: string | null, storage: KeyValueStorage | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.removeItem(scopeKeyFor(userId));
  } catch {
    /* 忽略清理异常 */
  }
}

/**
 * 登录后平滑迁移：用户键已有对话时以用户键为准；用户键为空而游客键有内容时，
 * 把游客态迁入用户键并清游客键，返回应水合的状态（无则 null）。
 */
export function migrateGuestToUser(
  userId: string,
  storage: KeyValueStorage | null = defaultStorage(),
): ConciergePersistedState | null {
  if (!storage || !userId) return null;
  const userState = loadState(userId, storage);
  if (userState && (userState.messages.length > 0 || userState.sideTopics.length > 0)) return userState;
  const guestState = loadState(null, storage);
  if (!guestState) return userState;
  const hasGuestContent =
    guestState.messages.length > 0 ||
    guestState.sideTopics.length > 0 ||
    guestState.currentDraft.category.trim().length > 0 ||
    guestState.butlerName !== DEFAULT_BUTLER_NAME;
  if (!hasGuestContent) return userState;
  const merged: ConciergePersistedState = {
    ...guestState,
    householdGroupId: userState?.householdGroupId ?? guestState.householdGroupId,
  };
  if (saveState(userId, merged, storage)) clearState(null, storage);
  return merged;
}
