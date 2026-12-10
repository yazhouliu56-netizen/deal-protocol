// @vitest-environment jsdom
/** 5A useVoiceConversation 考卷：原生识别实时回传 + 原生播报/打断。 */
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useVoiceConversation, type VoiceConversation } from "./useVoiceConversation";

class FakeReco {
  static last: FakeReco | null = null;
  lang = "";
  interimResults = false;
  continuous = false;
  maxAlternatives = 1;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  constructor() {
    FakeReco.last = this;
  }
  start() {}
  stop() {}
  abort() {}
}

const synth = {
  speak: vi.fn((u: { onend?: (() => void) | null }) => {
    queueMicrotask(() => u.onend?.());
  }),
  cancel: vi.fn(),
  getVoices: () => [],
  paused: false,
  pending: false,
  speaking: false,
};

let voice: VoiceConversation | null = null;
function Probe() {
  const v = useVoiceConversation();
  useEffect(() => {
    voice = v;
  });
  return null;
}

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = [];
function mountProbe() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  act(() => {
    root.render(<Probe />);
  });
  return container;
}

beforeEach(() => {
  FakeReco.last = null;
  synth.speak.mockClear();
  synth.cancel.mockClear();
  (window as unknown as Record<string, unknown>).webkitSpeechRecognition = FakeReco;
  Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  (globalThis as unknown as Record<string, unknown>).SpeechSynthesisUtterance = class {
    text = "";
    lang = "";
    rate = 1;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(t: string) {
      this.text = t;
    }
  };
});
afterEach(() => {
  for (const m of mounted.splice(0)) {
    act(() => m.root.unmount());
    m.container.remove();
  }
  delete (window as unknown as Record<string, unknown>).webkitSpeechRecognition;
});

describe("useVoiceConversation", () => {
  it("原生识别可用时 startListening 走 Web Speech，final 结果回 onText", async () => {
    mountProbe();
    expect(voice?.webSpeechSupported).toBe(true);
    const onText = vi.fn();
    await act(async () => {
      await voice!.startListening({ onText });
    });
    expect(FakeReco.last).not.toBeNull();
    expect(voice?.listening).toBe(true);
    await act(async () => {
      FakeReco.last!.onresult!({
        resultIndex: 0,
        results: [Object.assign([{ transcript: "明天下午找人装空调" }], { isFinal: true })],
      });
    });
    expect(onText).toHaveBeenCalledWith("明天下午找人装空调");
  });

  it("speakText 优先原生播报，stopSpeaking 取消播报", async () => {
    mountProbe();
    expect(voice?.browserTtsSupported).toBe(true);
    await act(async () => {
      await voice!.speakText("你好，我是助手");
    });
    expect(synth.speak).toHaveBeenCalled();
    await act(async () => {
      voice!.stopSpeaking();
    });
    expect(synth.cancel).toHaveBeenCalled();
  });
});
