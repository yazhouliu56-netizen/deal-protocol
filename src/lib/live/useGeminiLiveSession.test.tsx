// @vitest-environment jsdom
/**
 * 7A useGeminiLiveSession 考卷（打桩 SDK/WebAudio）：
 * 连接→setupComplete 启动采集、toolCall 白名单分发+SILENT 回响应、音频帧排程与 interrupted 打断、转写回调。
 */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface FakeSource {
  started: boolean;
  stopped: boolean;
  onended: (() => void) | null;
  start: () => void;
  stop: () => void;
  connect: () => void;
}

const state = vi.hoisted(() => ({
  callbacks: null as {
    onopen?: (() => void) | null;
    onmessage: (msg: unknown) => void;
    onerror?: ((e: unknown) => void) | null;
    onclose?: ((e: unknown) => void) | null;
  } | null,
  connectParams: null as Record<string, unknown> | null,
  session: {
    sendRealtimeInput: vi.fn(),
    sendToolResponse: vi.fn(),
    sendClientContent: vi.fn(),
    close: vi.fn(),
  },
  sources: [] as FakeSource[],
}));

vi.mock("@google/genai", () => ({
  Modality: { AUDIO: "AUDIO", TEXT: "TEXT" },
  GoogleGenAI: class FakeGoogleGenAI {
    live = {
      connect: async (params: Record<string, unknown>) => {
        state.connectParams = params;
        state.callbacks = (params as { callbacks: typeof state.callbacks }).callbacks;
        return state.session;
      },
    };
  },
}));

import {
  useGeminiLiveSession,
  type GeminiLiveSession,
  type GeminiLiveSessionOptions,
} from "./useGeminiLiveSession";
import { floatToPcm16Base64 } from "./pcm";

class FakeBufferSource implements FakeSource {
  buffer: unknown = null;
  onended: (() => void) | null = null;
  started = false;
  stopped = false;
  connect() {}
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
    const cb = this.onended;
    this.onended = null;
    cb?.();
  }
}

class FakeAudioContext {
  currentTime = 0;
  sampleRate = 48000;
  destination = {};
  audioWorklet = { addModule: async () => {} };
  createMediaStreamSource() {
    return { connect: () => {} };
  }
  createAnalyser() {
    return {
      fftSize: 512,
      connect: () => {},
      disconnect: () => {},
      getFloatTimeDomainData: (arr: Float32Array) => arr.fill(0),
    };
  }
  createGain() {
    return { gain: { value: 1 }, connect: () => {} };
  }
  createBuffer(_ch: number, length: number, sr: number) {
    return { length, sampleRate: sr, copyToChannel: () => {} };
  }
  createBufferSource() {
    const s = new FakeBufferSource();
    state.sources.push(s);
    return s;
  }
  close() {
    return Promise.resolve();
  }
}

class FakeAudioWorkletNode {
  port = { onmessage: null as unknown, postMessage: () => {} };
  connect() {}
  disconnect() {}
}

let live: GeminiLiveSession | null = null;
function Probe(props: GeminiLiveSessionOptions) {
  const v = useGeminiLiveSession(props);
  useEffect(() => {
    live = v;
  });
  return null;
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = [];
function mount(props: GeminiLiveSessionOptions) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<Probe {...props} />);
  });
  mounted.push({ root, container });
  return container;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  state.callbacks = null;
  state.connectParams = null;
  state.sources = [];
  state.session.sendRealtimeInput.mockClear();
  state.session.sendToolResponse.mockClear();
  state.session.sendClientContent.mockClear();
  state.session.close.mockClear();
  (window as unknown as Record<string, unknown>).AudioContext = FakeAudioContext;
  (window as unknown as Record<string, unknown>).AudioWorkletNode = FakeAudioWorkletNode;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => ({
        getTracks: () => [{ stop: () => {}, enabled: true }],
      }),
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ token: "auth_tokens/fake", model: "gemini-4-live", apiVersion: "v1alpha" }),
    })),
  );
});
afterEach(() => {
  for (const mm of mounted.splice(0)) {
    act(() => mm.root.unmount());
    mm.container.remove();
  }
  vi.unstubAllGlobals();
});

async function connectAndOpen(props: GeminiLiveSessionOptions) {
  mount(props);
  await act(async () => {
    await live!.connect();
  });
  await act(async () => {
    state.callbacks!.onmessage({ setupComplete: { sessionId: "s1" } } as never);
    await wait(20);
  });
}

describe("useGeminiLiveSession", () => {
  it("连接后以令牌模型建连，setupComplete 进入采集状态", async () => {
    await connectAndOpen({ idleTimeoutMs: 0 });
    expect(state.connectParams?.model).toBe("gemini-4-live");
    expect(live?.state).toBe("listening");
  });

  it("toolCall patch 经白名单分发并以 SILENT 回响应；未知工具静默错误响应", async () => {
    const onPatch = vi.fn();
    await connectAndOpen({ idleTimeoutMs: 0, onPatch });
    await act(async () => {
      state.callbacks!.onmessage({
        toolCall: {
          functionCalls: [
            { id: "c1", name: "patch_contract_draft", args: { category: "跑腿", budgetYuan: 40 } },
          ],
        },
      } as never);
    });
    expect(onPatch).toHaveBeenCalledWith({ category: "跑腿", budgetYuan: 40 });
    const firstResp = state.session.sendToolResponse.mock.calls[0][0] as {
      functionResponses: Array<{ id?: string; name: string; scheduling: string }>;
    };
    expect(firstResp.functionResponses[0].scheduling).toBe("SILENT");
    expect(firstResp.functionResponses[0].id).toBe("c1");

    await act(async () => {
      state.callbacks!.onmessage({
        toolCall: { functionCalls: [{ id: "c2", name: "evil_tool", args: {} }] },
      } as never);
    });
    expect(onPatch).toHaveBeenCalledTimes(1);
    const secondResp = state.session.sendToolResponse.mock.calls[1][0] as {
      functionResponses: Array<{ response: { output: { ok: boolean } } }>;
    };
    expect(secondResp.functionResponses[0].response.output.ok).toBe(false);
  });

  it("音频帧排程播放，interrupted 立刻停播（Barge-in）", async () => {
    await connectAndOpen({ idleTimeoutMs: 0 });
    const frame = floatToPcm16Base64(new Float32Array(2400).fill(0.25));
    await act(async () => {
      state.callbacks!.onmessage({
        serverContent: {
          modelTurn: { parts: [{ inlineData: { data: frame, mimeType: "audio/pcm;rate=24000" } }] },
        },
      } as never);
    });
    expect(state.sources.length).toBeGreaterThan(0);
    expect(state.sources[0].started).toBe(true);
    expect(state.sources[0].stopped).toBe(false);
    await act(async () => {
      state.callbacks!.onmessage({ serverContent: { interrupted: true } } as never);
    });
    expect(state.sources[0].stopped).toBe(true);
  });

  it("转写回调（输入终稿/输出）与本地 interrupt/disconnect", async () => {
    const onInput = vi.fn();
    const onOutput = vi.fn();
    await connectAndOpen({ idleTimeoutMs: 0, onInputTranscript: onInput, onOutputTranscript: onOutput });
    await act(async () => {
      state.callbacks!.onmessage({
        serverContent: { inputTranscription: { text: "明天下午送文件" } },
      } as never);
      state.callbacks!.onmessage({
        serverContent: { outputTranscription: { text: "好的，我记下了" } },
      } as never);
    });
    expect(onInput).toHaveBeenCalledWith("明天下午送文件", true);
    expect(onOutput).toHaveBeenCalledWith("好的，我记下了");
    await act(async () => {
      live!.disconnect();
    });
    expect(state.session.close).toHaveBeenCalled();
    expect(live?.state).toBe("idle");
  });
});
