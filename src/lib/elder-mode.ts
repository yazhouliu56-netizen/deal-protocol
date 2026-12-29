/**
 * 批19A 长辈大字模式偏好（本地持久化键 + 纯读写口径）：
 * - 初值 false 两端一致（水合守卫：仅 mounted 后读取并应用 class）；
 * - 开启后给 <html> 加 .elder-mode（globals.css 放大根字号 + 高对比文本变量）。
 * UI 第 4 刀：写入同时双写轻量 cookie（oto-elder-mode），根布局启动脚本首屏同步读取
 * cookie/localStorage 落 class 实现公开页零闪烁贯通；cookie 存在时以 cookie 为准，
 * 旧 localStorage 键作迁移兜底。布局启动脚本字面量须与本文件键名保持一致。
 */
export const ELDER_MODE_STORAGE_KEY = "oto:elder-mode-v1";
export const ELDER_MODE_COOKIE_KEY = "oto-elder-mode";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** 从 Cookie 字符串解析大字偏好：键存在返回布尔，不存在返回 null（回落 localStorage）。 */
export function parseElderModeCookie(cookieString: string | null | undefined): boolean | null {
  if (!cookieString) return null;
  const m = cookieString.match(new RegExp(`(?:^|;\\s*)${ELDER_MODE_COOKIE_KEY}=([01])`));
  return m ? m[1] === "1" : null;
}

function readDocumentCookie(): string | null {
  try {
    return typeof document !== "undefined" ? document.cookie : null;
  } catch {
    return null;
  }
}

export function readElderModePref(storage: StorageLike | null = defaultStorage()): boolean {
  try {
    const fromCookie = parseElderModeCookie(readDocumentCookie());
    if (fromCookie !== null) return fromCookie;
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
  try {
    if (typeof document !== "undefined") {
      document.cookie = `${ELDER_MODE_COOKIE_KEY}=${on ? "1" : "0"}; path=/; max-age=31536000; SameSite=Lax`;
    }
  } catch {
    /* Cookie 不可用静默（localStorage 仍兜底） */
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
