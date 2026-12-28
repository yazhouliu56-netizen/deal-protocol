import { NextResponse } from "next/server";
import { getAIModel } from "@/lib/ai-provider";
import { generateText } from "ai";
import { google } from "@ai-sdk/google";
import { aiIpGuard } from "@/lib/ai-public-guard";
import { extensionForMime, mimeForExtension } from "@/lib/voice/recorder-codec";

/**
 * 上行音频的 (文件名, mediaType) 收口（第 4 刀）：优先 blob.type（录音协商的真实格式），
 * 缺失/不可信（空或 octet-stream）时由文件名扩展名反推；iOS mp4 落 .m4a。
 */
export function resolveAsrUpload(blob: { type?: string; name?: string }): { filename: string; mediaType: string } {
  const rawName = (blob.name ?? "").split(/[\\/]/).pop() ?? "";
  const type = (blob.type ?? "").trim().toLowerCase();
  const byExt = rawName.includes(".") ? mimeForExtension(rawName) : "audio/webm";
  const mediaType = type.startsWith("audio/") ? type : byExt;
  const ext = extensionForMime(mediaType);
  const safeBase = rawName.replace(/\.[^.]*$/, "").replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 32) || "voice";
  return { filename: `${safeBase}.${ext}`, mediaType };
}

/**
 * 音频多模态模型选择（5A 修复）：优先显式 Gemini Flash（原生多模态音频通道），
 * 无 Gemini Key 时回落网关默认模型。禁止走 getAIModel 的 OpenAI 兼容链首位碰运气——
 * 其 system 消息形态会触发 AI_InvalidPromptError（历史故障根源）。
 */
export function resolveAudioModel() {
  const key = process.env.GEMINI_API_KEY ?? "";
  if (key && key !== "mock") {
    return google(process.env.GEMINI_MODEL ?? "gemini-2.5-flash");
  }
  return getAIModel();
}

export const runtime = "nodejs";
export const maxDuration = 60;

const UPSTREAM = "https://open.bigmodel.cn/api/paas/v4/audio/transcriptions";
const API_KEY = process.env.ZHIPU_API_KEY ?? "";
const MODEL = process.env.ZHIPU_ASR_MODEL ?? "glm-asr-2512";

/**
 * 语音链合流（D-08 裁决：ai/asr + asr → 单一 /api/asr）：
 * - form 含 `file` → GLM-ASR-2512 音频转写（stream=false，返回 { text }）；
 *   key 缺失/上游失败返回 503，客户端降级 Web Speech API。
 * - form 含 `rawText`/`audio` → LLM 协议提取（返回 { success, text, protocol }）。
 * - 不落任何缓存/日志（语音隐私血液，宪法 #8）。
 */
export async function POST(req: Request) {
  // Phase0 F-03：语音转写属游客 AI——IP 限流 10/min，音频体积上限 25MB。
  const limited = aiIpGuard(req, "asr", 10);
  if (limited) return limited;
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }

  const file = form.get("file");
  const rawText = form.get("rawText") as string | null;
  const audio = form.get("audio") as Blob | null;

  if (file instanceof Blob && file.size > 0) {
    if (file.size > 25 * 1024 * 1024) {
      return NextResponse.json({ error: "audio too large (>25MB)" }, { status: 400 });
    }
    return transcribe(file);
  }

  let inputText = rawText;
  if (audio && audio.size > 0) {
    if (audio.size > 25 * 1024 * 1024) {
      return NextResponse.json({ error: "audio too large (>25MB)" }, { status: 400 });
    }
    const arrayBuffer = await audio.arrayBuffer();
    const base64 = Buffer.from(arrayBuffer).toString("base64");
    const model = resolveAudioModel();
    // 5A 修复：系统提示走 instructions（AI SDK 标准字段），messages 只放 user 轮——
    // 历史实现把 role:"system" 塞进 messages，在 Gemini 通道上必抛 AI_InvalidPromptError。
    const { text: transcription } = await generateText({
      model,
      instructions:
        "You are a Mandarin Chinese speech-to-text transcriber. Transcribe the audio exactly as spoken. Output ONLY the transcribed text, nothing else.",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Transcribe this audio recording:" },
            { type: "file", data: { type: "data", data: base64 }, mediaType: resolveAsrUpload(audio).mediaType },
          ],
        },
      ],
    });
    inputText = transcription;
  }

  if (!inputText || !inputText.trim()) {
    return NextResponse.json({ success: false, error: "No input text or audio provided" }, { status: 400 });
  }
  // Phase0 F-03：进提取 prompt 前收口长度（转写超长文本同样截断）。
  inputText = inputText.slice(0, 4000);

  try {
    const model = getAIModel();
    const { text: extraction } = await generateText({
      model,
      // 5A 同源修复：提取轮同样禁止 messages.system（部分通道必抛 InvalidPrompt），改走 instructions。
      instructions: `You are a protocol extraction assistant. Extract a structured service protocol from the user's request.

Respond with a JSON object (ONLY valid JSON, no markdown) in this exact format:
{
  "category": "家政 | 交友 | 按摩 | 医疗陪护 | 其他",
  "title": "简短标题",
  "budget": 数字(元),
  "pricing_type": "一口价 | 按小时计费",
  "service_time": "服务时间描述",
  "address_hint": "地点线索",
  "special_requirements": ["要求1", "要求2"]
}`,
      messages: [{ role: "user", content: inputText }],
      temperature: 0.2,
    });

    let protocol: Record<string, unknown>;
    try {
      protocol = JSON.parse(extraction);
    } catch {
      return NextResponse.json({ success: false, error: "Failed to parse protocol extraction from AI" }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      text: inputText,
      protocol,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

/** GLM-ASR 转写：file → { text }。 */
async function transcribe(file: Blob): Promise<NextResponse> {
  if (!API_KEY) {
    return NextResponse.json(
      { error: "ZHIPU_API_KEY not configured (voice ASR)" },
      { status: 503 }
    );
  }
  if (file.size > 25 * 1024 * 1024) {
    return NextResponse.json({ error: "file too large (>25MB)" }, { status: 400 });
  }

  const upstream = new FormData();
  upstream.append("model", MODEL);
  upstream.append("stream", "false");
  upstream.append("file", file, resolveAsrUpload(file).filename);

  try {
    const res = await fetch(UPSTREAM, {
      method: "POST",
      headers: { Authorization: `Bearer ${API_KEY}` },
      body: upstream,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return NextResponse.json(
        { error: `upstream ${res.status}: ${text.slice(0, 300)}` },
        { status: res.status >= 500 ? 503 : 502 }
      );
    }
    const data = (await res.json()) as { text?: string };
    if (!data.text) {
      return NextResponse.json({ error: "empty transcription" }, { status: 502 });
    }
    return NextResponse.json({ text: data.text });
  } catch (err) {
    return NextResponse.json(
      { error: `asr upstream failed: ${err instanceof Error ? err.message : err}` },
      { status: 503 }
    );
  }
}
