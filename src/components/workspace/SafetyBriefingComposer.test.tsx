// @vitest-environment jsdom
/**
 * 第2-1B刀简报录入卡考卷：20 秒自动停录转写、隐患多选、提交防连点。
 * MediaRecorder 与 ASR 客户端打桩（录音协商纯函数走真实 pickRecorderCodec）。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transcribeMock = vi.fn(async () => "现场已整理好，请放心");
vi.mock("@/adapters/ai/voice/asrClient", () => ({
  transcribeViaApi: (...a: unknown[]) => transcribeMock(...(a as [])),
}));

import SafetyBriefingComposer from "./SafetyBriefingComposer";

class FakeRecorder {
  static instances: FakeRecorder[] = [];
  static isTypeSupported = () => true;
  mimeType = "audio/webm";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  started = false;
  stopped = false;
  constructor() { FakeRecorder.instances.push(this); }
  start() { this.started = true; }
  stop() {
    this.stopped = true;
    this.ondataavailable?.({ data: new Blob(["audio"], { type: "audio/webm" }) });
    this.onstop?.();
  }
}

let container: HTMLDivElement;
beforeEach(() => {
  FakeRecorder.instances = [];
  transcribeMock.mockClear();
  (globalThis as Record<string, unknown>).MediaRecorder = FakeRecorder;
  Object.defineProperty(window.navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: () => {} }] })) },
  });
  container = document.createElement("div");
  document.body.appendChild(container);
});
afterEach(() => {
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mount(ui: React.ReactNode) {
  const root = createRoot(container);
  act(() => { root.render(ui); });
  return root;
}

describe("SafetyBriefingComposer", () => {
  it("隐患胶囊多选切换（可多选、再点取消）", async () => {
    mount(<SafetyBriefingComposer contractId="ct1" />);
    const bath = container.querySelector('[data-testid="fall-risk-浴室缺少防滑垫"]') as HTMLButtonElement;
    const carpet = container.querySelector('[data-testid="fall-risk-地毯门槛易滑"]') as HTMLButtonElement;
    await act(async () => { bath.click(); carpet.click(); });
    expect(bath.getAttribute("aria-pressed")).toBe("true");
    expect(carpet.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { bath.click(); });
    expect(bath.getAttribute("aria-pressed")).toBe("false");
    expect(carpet.getAttribute("aria-pressed")).toBe("true");
  });

  it("20 秒自动停录：倒计时到点停录并转写回填文本框", async () => {
    vi.useFakeTimers();
    mount(<SafetyBriefingComposer contractId="ct1" />);
    const startBtn = container.querySelector('[data-testid="briefing-record-btn"]') as HTMLButtonElement;
    await act(async () => { startBtn.click(); await Promise.resolve(); await Promise.resolve(); });
    expect(FakeRecorder.instances).toHaveLength(1);
    expect(FakeRecorder.instances[0].started).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(FakeRecorder.instances[0].stopped).toBe(true);
    expect(transcribeMock).toHaveBeenCalledTimes(1);
    const ta = container.querySelector('[data-testid="briefing-summary-input"]') as HTMLTextAreaElement;
    expect(ta.value).toContain("现场已整理好");
  });

  it("提交防连点：连点只发一次 POST，成功触发回调", async () => {
    let resolveFetch: ((v: unknown) => void) | null = null;
    const fetchMock = vi.fn(() => new Promise((resolve) => { resolveFetch = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const onSubmitted = vi.fn();
    mount(<SafetyBriefingComposer contractId="ct1" onSubmitted={onSubmitted} />);
    const ta = container.querySelector('[data-testid="briefing-summary-input"]') as HTMLTextAreaElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(ta, "现场已整理完毕地面干净");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submitBtn = container.querySelector('[data-testid="briefing-submit-btn"]') as HTMLButtonElement;
    await act(async () => { submitBtn.click(); submitBtn.click(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain("/briefing");
    await act(async () => {
      resolveFetch?.({
        ok: true,
        json: async () => ({ briefing: { polishedText: "今日简报正文", fallRisks: [], createdAt: "2026-12-20T12:00:00Z", aiPolished: true, proofCount: 1 } }),
      });
      await Promise.resolve();
    });
    expect(onSubmitted).toHaveBeenCalledTimes(1);
  });
});
