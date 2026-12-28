// @vitest-environment node
/**
 * 5A ASR 修复回归考卷：音频转写禁用 messages.system（历史 AI_InvalidPromptError 根源），
 * 系统提示走 instructions，且显式选用 Gemini 多模态模型。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { generateTextMock, googleMock } = vi.hoisted(() => ({
  // 第一轮（转写，instructions 含 speech-to-text）回中文文本；第二轮（协议提取）回合法 JSON。
  generateTextMock: vi.fn(async (args: { instructions?: string }) =>
    args?.instructions?.includes("speech-to-text")
      ? { text: "你好世界" }
      : { text: JSON.stringify({ category: "家政", title: "保洁", budget: 100, pricing_type: "一口价", service_time: "", address_hint: "", special_requirements: [] }) },
  ),
  googleMock: vi.fn(() => "GEMINI_MODEL_SENTINEL"),
}));

vi.mock("ai", () => ({ generateText: generateTextMock }));
vi.mock("@ai-sdk/google", () => ({ google: googleMock }));
vi.mock("@/lib/ai-provider", () => ({ getAIModel: () => "FALLBACK_MODEL" }));
vi.mock("@/lib/ai-public-guard", () => ({ aiIpGuard: () => null }));

import { POST, resolveAsrUpload, resolveAudioModel } from "./route";

const savedKey = process.env.GEMINI_API_KEY;
const savedModel = process.env.GEMINI_MODEL;
function setEnv(k: string, v: string | undefined) {
  if (v === undefined) delete (process.env as Record<string, string>)[k];
  else (process.env as Record<string, string>)[k] = v;
}

beforeEach(() => {
  generateTextMock.mockClear();
  googleMock.mockClear();
  setEnv("GEMINI_API_KEY", "test-gemini-key");
  setEnv("GEMINI_MODEL", undefined);
});
afterEach(() => {
  setEnv("GEMINI_API_KEY", savedKey);
  setEnv("GEMINI_MODEL", savedModel);
});

describe("resolveAudioModel", () => {
  it("有 Gemini Key 时显式选 Gemini Flash（默认 2.5-flash）", () => {
    expect(resolveAudioModel()).toBe("GEMINI_MODEL_SENTINEL");
    expect(googleMock).toHaveBeenCalledWith("gemini-2.5-flash");
  });

  it("无 Key 回落网关默认模型", () => {
    setEnv("GEMINI_API_KEY", "");
    expect(resolveAudioModel()).toBe("FALLBACK_MODEL");
  });
});

describe("POST /api/asr 音频链（5A 修复）", () => {
  it("转写调用不含 system 角色、系统提示走 instructions", async () => {
    const form = new FormData();
    form.append("audio", new Blob(["fake-audio"], { type: "audio/wav" }), "voice.wav");
    const req = new Request("http://localhost/api/asr", { method: "POST", body: form });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { success?: boolean; text?: string };
    expect(json.success).toBe(true);
    expect(json.text).toBe("你好世界");

    const firstCall = generateTextMock.mock.calls[0][0] as {
      instructions?: string;
      messages: Array<{ role: string; content: unknown }>;
      model: unknown;
    };
    expect(firstCall.model).toBe("GEMINI_MODEL_SENTINEL");
    expect(firstCall.instructions).toContain("speech-to-text");
    expect(firstCall.messages.some((m) => m.role === "system")).toBe(false);
    expect(firstCall.messages[0].role).toBe("user");
  });
});

describe("resolveAsrUpload（第4刀格式收口）", () => {
  it("iOS mp4 录音落 .m4a 且 mediaType 为 audio/mp4", () => {
    expect(resolveAsrUpload({ type: "audio/mp4", name: "voice.mp4" })).toEqual({
      filename: "voice.m4a",
      mediaType: "audio/mp4",
    });
  });

  it("blob.type 缺失时由扩展名反推；路径与非法字符被清洗", () => {
    expect(resolveAsrUpload({ type: "", name: "../../my voice.webm" }).mediaType).toBe("audio/webm");
    expect(resolveAsrUpload({ type: "application/octet-stream", name: "a/b.ogg" })).toEqual({
      filename: "b.ogg",
      mediaType: "audio/ogg",
    });
    expect(resolveAsrUpload({ type: "audio/webm;codecs=opus" }).filename).toBe("voice.webm");
  });
});
