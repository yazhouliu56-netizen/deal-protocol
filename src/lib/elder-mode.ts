/**
 * 批19A 长辈大字模式偏好（本地持久化键 + 纯读写口径）：
 * - 初值 false 两端一致（水合守卫：仅 mounted 后读取并应用 class）；
 * - 开启后给 <html> 加 .elder-mode（globals.css 放大根字号 + 高对比文本变量）。
 */
export const ELDER_MODE_STORAGE_KEY = "oto:elder-mode-v1";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readElderModePref(storage: StorageLike | null = defaultStorage()): boolean {
  try {
    return storage?.getItem(ELDER_MODE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeElderModePref(on: boolean, storage: StorageLike | null = defaultStorage()): void {
  try {
    storage?.setItem(ELDER_MODE_STORAGE_KEY, on ? "1" : "0");
  } catch {
    /* 存储不可用静默（本次会话仍生效） */
  }
}

/** 把 elder-mode class 同步到根元素（SSR 无 document 时安全空转）。 */
export function applyElderModeClass(on: boolean, root?: { classList: { toggle: (c: string, f?: boolean) => void } } | null): void {
  const target = root ?? (typeof document !== "undefined" ? document.documentElement : null);
  try {
    target?.classList.toggle("elder-mode", on);
  } catch {
    /* 无 DOM 环境空转 */
  }
}
