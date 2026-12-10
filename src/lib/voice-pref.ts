/**
 * 语音播报偏好（5B）：本地持久化 + 跨组件同步。
 * 默认开（未设置过时）；仅在客户端事件/挂载后读取，禁止进首帧渲染（水合铁律）。
 */
const KEY = "oto:voice-broadcast";
export const VOICE_PREF_EVENT = "oto:voice-pref-changed";

export function readVoiceBroadcastPref(): boolean {
  try {
    if (typeof window === "undefined") return true;
    const v = window.localStorage.getItem(KEY);
    return v ? v === "on" : true;
  } catch {
    return true;
  }
}

export function writeVoiceBroadcastPref(on: boolean): void {
  try {
    window.localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    /* 无存储能力时仅靠事件同步 */
  }
  try {
    window.dispatchEvent(new Event(VOICE_PREF_EVENT));
  } catch {
    /* ignore */
  }
}

export function subscribeVoiceBroadcastPref(cb: (on: boolean) => void): () => void {
  const handler = () => cb(readVoiceBroadcastPref());
  window.addEventListener(VOICE_PREF_EVENT, handler);
  window.addEventListener("storage", handler);
  return () => {
    window.removeEventListener(VOICE_PREF_EVENT, handler);
    window.removeEventListener("storage", handler);
  };
}
