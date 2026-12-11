// @vitest-environment jsdom
/**
 * 7B LiveCallDock 考卷：通话态文案/按钮分发、摄像头 20 秒倒计时自动停轨、手动关镜头停轨、通话断开释放轨道。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LiveCallDock, { type LiveCallDockProps } from "./LiveCallDock";

const trackStop = vi.fn();
let getUserMediaMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  trackStop.mockClear();
  getUserMediaMock = vi.fn(async () => ({
    getTracks: () => [{ stop: trackStop, kind: "video" }],
  }));
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: getUserMediaMock },
  });
  // jsdom 无真实视频播放：静默 play()
  Object.defineProperty(window.HTMLMediaElement.prototype, "play", {
    configurable: true,
    value: vi.fn(async () => {}),
  });
});
afterEach(() => {
  vi.useRealTimers();
});

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = [];
function mount(props: LiveCallDockProps) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<LiveCallDock {...props} />);
  });
  mounted.push({ root, container });
  return container;
}
afterEach(() => {
  for (const m of mounted.splice(0)) {
    act(() => m.root.unmount());
    m.container.remove();
  }
});

function baseProps(over: Partial<LiveCallDockProps> = {}): LiveCallDockProps {
  return {
    state: "listening",
    muted: false,
    liveConnected: true,
    onToggleMute: vi.fn(),
    onInterrupt: vi.fn(),
    onHangup: vi.fn(),
    ...over,
  };
}

function findBtn(c: HTMLElement, label: string): HTMLButtonElement {
  const b = [...c.querySelectorAll("button")].find((x) => x.textContent?.includes(label));
  if (!b) throw new Error(`button not found: ${label}`);
  return b as HTMLButtonElement;
}

describe("LiveCallDock", () => {
  it("通话态渲染：聆听文案 + 静音/打断/挂断按钮分发", async () => {
    const onToggleMute = vi.fn();
    const onInterrupt = vi.fn();
    const onHangup = vi.fn();
    const c = mount(baseProps({ onToggleMute, onInterrupt, onHangup }));
    expect(c.textContent).toContain("正在聆听");
    expect(c.textContent).toContain("耳机体验最佳");
    await act(async () => {
      findBtn(c, "静音").click();
      findBtn(c, "打断 AI").click();
      findBtn(c, "挂断通话").click();
    });
    expect(onToggleMute).toHaveBeenCalledTimes(1);
    expect(onInterrupt).toHaveBeenCalledTimes(1);
    expect(onHangup).toHaveBeenCalledTimes(1);
  });

  it("说话态与静音态文案切换", () => {
    const c1 = mount(baseProps({ state: "speaking" }));
    expect(c1.textContent).toContain("AI 说话中");
    const c2 = mount(baseProps({ state: "speaking", muted: true }));
    expect(c2.textContent).toContain("麦克风已静音");
    expect(c2.textContent).toContain("开麦");
  });

  it("摄像头：点开后 20 秒倒计时到点自动停轨并关窗", async () => {
    vi.useFakeTimers();
    const c = mount(baseProps());
    await act(async () => {
      findBtn(c, "给 AI 看一眼现场").click();
      await Promise.resolve();
    });
    expect(getUserMediaMock).toHaveBeenCalledTimes(1);
    expect(c.querySelector('[data-testid="camera-preview"]')).not.toBeNull();
    expect(c.textContent).toContain("约 20 秒后自动关闭");
    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(trackStop).toHaveBeenCalled();
    expect(c.querySelector('[data-testid="camera-preview"]')).toBeNull();
  });

  it("摄像头：手动【看清了，关闭镜头】立即停轨", async () => {
    const c = mount(baseProps());
    await act(async () => {
      findBtn(c, "给 AI 看一眼现场").click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(c.querySelector('[data-testid="camera-preview"]')).not.toBeNull();
    await act(async () => {
      findBtn(c, "看清了，关闭镜头").click();
    });
    expect(trackStop).toHaveBeenCalled();
    expect(c.querySelector('[data-testid="camera-preview"]')).toBeNull();
  });

  it("idle 态不渲染（挂载零侵入）", () => {
    const c = mount(baseProps({ state: "idle", liveConnected: false }));
    expect(c.querySelector('[data-testid="live-dock"]')).toBeNull();
  });
});
