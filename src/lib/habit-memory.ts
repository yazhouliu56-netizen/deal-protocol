import type { SupabaseClient } from "@supabase/supabase-js";
import { mergeHabitMemory, sanitizeHabitMemory, type UserProfile } from "@/base/memory/profile";

type Svc = SupabaseClient;

/**
 * 批13 跨设备习惯记忆落库层（profiles.habit_memory）：
 * 红线由 base 纯函数 sanitizeHabitMemory 守住（白名单三键，不存地址/金额明细）。
 * 读/写失败一律放行回落（#10 降级是设计）：读不到回 {}，写不进不阻断发单。
 */
export async function loadHabitMemory(svc: Svc, userId: string): Promise<Partial<UserProfile>> {
  try {
    const { data, error } = await svc.from("profiles").select("habit_memory").eq("id", userId).maybeSingle();
    if (error) return {};
    return sanitizeHabitMemory((data as { habit_memory?: unknown } | null)?.habit_memory);
  } catch {
    return {};
  }
}

export async function mergeAndSaveHabitMemory(
  svc: Svc,
  userId: string,
  patch: unknown,
): Promise<Partial<UserProfile>> {
  const current = await loadHabitMemory(svc, userId);
  const next = mergeHabitMemory(current, patch);
  try {
    const { error } = await svc.from("profiles").update({ habit_memory: next }).eq("id", userId);
    if (error) console.error("[habit-memory] save failed:", error.message ?? error);
  } catch (e) {
    console.error("[habit-memory] save threw:", e instanceof Error ? e.message : String(e));
  }
  return next;
}
