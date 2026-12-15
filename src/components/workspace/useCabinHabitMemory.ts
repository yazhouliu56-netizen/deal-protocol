"use client";

/**
 * 批13 拆分：对话舱习惯记忆 Hook（自 AiDemandCabin 原位抽出，行为逐字不变）。
 * - 本地画像先行：挂载时读 localStorage 画像，草案时间为空则按历史时段习惯预填（游客亦享）；
 * - 登录后与云端 profiles.habit_memory 双向合并：服务端值覆盖本地同键并回写本地；
 * - 手改学习：learnFromEdit 把时段/价格倾向/备注习惯三键沉淀（本地 + 登录时 PATCH 云端）。
 * 红线：位置与金额明细永不入记忆（base 纯函数白名单守住）。
 */
import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { TalkDraft } from "@/base/order/publish-draft";
import { rememberEdit, resolveDefaults, sanitizeHabitMemory, type UserProfile } from "@/base/memory/profile";
import { loadProfile, saveProfile } from "@/lib/profile-store";

export function useCabinHabitMemory(deps: {
  isAuthed: boolean;
  draftRef: MutableRefObject<TalkDraft>;
  setDraft: Dispatch<SetStateAction<TalkDraft>>;
  appendMsg: (role: "assistant" | "user", text: string) => void;
}): {
  learnFromEdit: (lineKey: "time" | "budget" | "note", value: unknown, prevBudgetYuan?: number) => void;
} {
  const { isAuthed, draftRef, setDraft, appendMsg } = deps;
  const habitRef = useRef<UserProfile | null>(null);
  const habitInitRef = useRef(false);
  const habitCloudRef = useRef(false);

  useEffect(() => {
    if (habitInitRef.current) return;
    habitInitRef.current = true;
    const local = loadProfile();
    habitRef.current = local;
    if (local?.timePref && !draftRef.current.time?.trim()) {
      const resolved = resolveDefaults({ time: draftRef.current.time ?? "" }, local);
      if (resolved.defaulted.length > 0) {
        draftRef.current = { ...draftRef.current, time: resolved.time };
        setDraft((prev) => (prev.time?.trim() ? prev : { ...prev, time: resolved.time }));
      }
    }
  }, [draftRef, setDraft]);

  useEffect(() => {
    if (!isAuthed || habitCloudRef.current) return;
    habitCloudRef.current = true;
    void (async () => {
      try {
        const r = await fetch("/api/profile");
        const j = (await r.json().catch(() => null)) as { user?: { habit_memory?: unknown } } | null;
        const serverHabit = sanitizeHabitMemory(j?.user?.habit_memory);
        if (Object.keys(serverHabit).length === 0) return;
        const merged: UserProfile = {
          ...(habitRef.current ?? loadProfile() ?? { updatedAt: Date.now() }),
          ...serverHabit,
        };
        habitRef.current = merged;
        saveProfile(merged);
        if (serverHabit.timePref && !draftRef.current.time?.trim()) {
          const resolved = resolveDefaults({ time: draftRef.current.time ?? "" }, merged);
          if (resolved.defaulted.length > 0) {
            draftRef.current = { ...draftRef.current, time: resolved.time };
            setDraft((prev) => (prev.time?.trim() ? prev : { ...prev, time: resolved.time }));
            appendMsg("assistant", `我记得您常约「${resolved.time}」，已先填上；不对直接改，我会记住新习惯。`);
          }
        }
      } catch {
        /* 云端习惯记忆读取失败保持本地画像 */
      }
    })();
  }, [appendMsg, draftRef, isAuthed, setDraft]);

  const learnFromEdit = useCallback(
    (lineKey: "time" | "budget" | "note", value: unknown, prevBudgetYuan?: number) => {
      try {
        const learned = rememberEdit(lineKey, value, { prevBudgetYuan });
        if (!learned) return;
        const next: UserProfile = {
          ...(habitRef.current ?? loadProfile() ?? { updatedAt: Date.now() }),
          ...learned,
          updatedAt: Date.now(),
        };
        habitRef.current = next;
        saveProfile(next);
        if (isAuthed) {
          void fetch("/api/profile", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ habitMemory: learned }),
          }).catch(() => {});
        }
      } catch {
        /* 学习失败不阻断手改主流程 */
      }
    },
    [isAuthed],
  );

  return { learnFromEdit };
}
