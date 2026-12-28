/**
 * 客户端语音识别链路：GLM-ASR（/api/asr `file`）优先 → 多模态 `audio` 兜底 → Web Speech API。
 * 录音由 MediaRecorder 完成（格式由 recorder-codec 协商）；这里只负责「音频 blob → 文本」，
 * 上行文件名按 blob 实际 mimeType 生成（iOS mp4 落 .m4a，不再硬编码 voice.webm）。
 */
import { filenameForAudioBlob } from "@/lib/voice/recorder-codec";

/** 浏览器原生语音识别（Chrome webkitSpeechRecognition）。 */
interface WebSpeechReco {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

function webSpeechSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    ("webkitSpeechRecognition" in window || "SpeechRecognition" in window)
  );
}

/**
 * Web Speech 兜底：全程录音（有静音断句则自动停），返回识别文本。
 * 不支持/识别失败 → reject（调用方提示）。
 */
export function recognizeWithWebSpeech(lang = "zh-CN"): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!webSpeechSupported()) {
      reject(new Error("web-speech-unavailable"));
      return;
    }
    const ctor = (
      window as unknown as {
        webkitSpeechRecognition?: new () => WebSpeechReco;
        SpeechRecognition?: new () => WebSpeechReco;
      }
    ).webkitSpeechRecognition ?? (window as unknown as { SpeechRecognition: new () => WebSpeechReco }).SpeechRecognition;
    const reco = new ctor();
    reco.lang = lang;
    reco.interimResults = false;
    reco.maxAlternatives = 1;
    reco.onresult = (e) => {
      const text = e.results[0]?.[0]?.transcript?.trim() ?? "";
      if (text) resolve(text);
      else reject(new Error("empty-transcript"));
    };
    reco.onerror = (e) => reject(new Error(e.error ?? "speech-error"));
    reco.onend = () => {};
    reco.start();
  });
}

/**
 * 主链路：录音 blob → /api/asr。
 * 第 4 刀国内主线：先试 `file` 字段（服务端智谱 GLM-ASR），失败再试 `audio` 字段（多模态兜底）；
 * 两者皆败 → 抛错由 recognizeSpeech 落浏览器原生识别。
 */
export async function transcribeViaApi(blob: Blob): Promise<string> {
  let lastError: unknown = null;
  const filename = filenameForAudioBlob(blob);
  for (const field of ["file", "audio"] as const) {
    try {
      const form = new FormData();
      form.append(field, blob, filename);
      const res = await fetch("/api/asr", { method: "POST", body: form });
      if (!res.ok) throw new Error(`api-asr ${res.status}`);
      const data = (await res.json()) as { text?: string };
      if (!data.text) throw new Error("empty-transcript");
      return data.text;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("api-asr failed");
}

/**
 * 完整降级链：GLM-ASR → Web Speech → 失败。
 * preferWebSpeech=true 时（无麦克风录音场景/明确指定）跳过 API 直达浏览器识别。
 */
export async function recognizeSpeech(
  blob: Blob | null,
  opts: { preferWebSpeech?: boolean } = {}
): Promise<string> {
  if (opts.preferWebSpeech || !blob) return recognizeWithWebSpeech();
  try {
    return await transcribeViaApi(blob);
  } catch {
    return recognizeWithWebSpeech();
  }
}