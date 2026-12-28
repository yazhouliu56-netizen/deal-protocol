/**
 * 录音格式协商（第 4 刀）：按运行环境真实能力挑选 MediaRecorder mimeType，
 * 杜绝硬编码 voice.webm 在 iPhone Safari / 微信内置浏览器上录传失败。
 * 优先级：iOS Safari 的 audio/mp4 优先（其 MediaRecorder 只支持 mp4/aac 系），
 * 桌面 Chrome 走 webm/opus，ogg 兜底。纯函数：能力判定由调用方注入便于单测。
 */

export interface RecorderCodec {
  mimeType: string;
  extension: string;
  filename: string;
}

/** 候选顺序即协商优先级（iOS mp4 第一，webm/opus 次之）。 */
export const RECORDER_MIME_CANDIDATES = [
  "audio/mp4",
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/ogg",
] as const;

/** mime → 文件扩展名（剥 codecs 参数；audio/mp4 录音惯例落 .m4a）。 */
export function extensionForMime(mimeType: string | null | undefined): string {
  const base = (mimeType ?? "").split(";")[0].trim().toLowerCase();
  switch (base) {
    case "audio/mp4":
    case "audio/m4a":
    case "audio/x-m4a":
      return "m4a";
    case "audio/webm":
      return "webm";
    case "audio/ogg":
      return "ogg";
    case "audio/mpeg":
      return "mp3";
    case "audio/aac":
      return "aac";
    case "audio/wav":
    case "audio/x-wav":
      return "wav";
    default:
      return "webm";
  }
}

/** 由扩展名反推 mime（服务端 ASR 对 blob.type 缺失/不可信时的兜底）。 */
export function mimeForExtension(filename: string | null | undefined): string {
  const ext = (filename ?? "").toLowerCase().split(".").pop() ?? "";
  switch (ext) {
    case "m4a":
    case "mp4":
      return "audio/mp4";
    case "webm":
      return "audio/webm";
    case "ogg":
      return "audio/ogg";
    case "mp3":
      return "audio/mpeg";
    case "aac":
      return "audio/aac";
    case "wav":
      return "audio/wav";
    default:
      return "audio/webm";
  }
}

function defaultIsSupported(mimeType: string): boolean {
  try {
    if (typeof window === "undefined") return false;
    const MR = window.MediaRecorder as typeof MediaRecorder | undefined;
    if (!MR || typeof MR.isTypeSupported !== "function") return false;
    return MR.isTypeSupported(mimeType);
  } catch {
    return false;
  }
}

/**
 * 协商当前环境可用的录音格式。
 * - isSupported 注入时按候选顺序取首个真实支持项；
 * - 无一支持（或能力 API 不可用）时回落 audio/webm（由 MediaRecorder 默认 mimeType 决定实际编码，
 *   上行文件名仍以最终 blob.type 为准，见 asrClient）。
 */
export function pickRecorderCodec(
  isSupported: (mimeType: string) => boolean = defaultIsSupported,
): RecorderCodec {
  for (const mimeType of RECORDER_MIME_CANDIDATES) {
    let ok = false;
    try {
      ok = isSupported(mimeType);
    } catch {
      ok = false;
    }
    if (ok) {
      const extension = extensionForMime(mimeType);
      return { mimeType, extension, filename: `voice.${extension}` };
    }
  }
  return { mimeType: "audio/webm", extension: "webm", filename: "voice.webm" };
}

/** 录音产物 → 上传文件名：以 blob 实际 type 为准（协商值可能与浏览器回落不一致）。 */
export function filenameForAudioBlob(blob: { type?: string }): string {
  const ext = extensionForMime(blob?.type || "audio/webm");
  return `voice.${ext}`;
}
