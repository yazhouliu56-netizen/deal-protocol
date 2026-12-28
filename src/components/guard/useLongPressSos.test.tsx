// @vitest-environment jsdom
/**
 * 第 2 刀长按考卷：按满时长触发；抖动（move/leave）不误中断；真松手/取消可取消；右键菜单拦截。
 * 另断言静默 SOS 按钮防劫持类（touch-none/select-none/-webkit 私有属性齐全）。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, it, expect, vi, afterEach } from "vitest";
import { useLongPressSos } from "./useLongPressSos";
import { SILENT_SOS_BUTTON_CLASS } from "./GuardStrip";

function Harness({ onTrigger, delayMs = 60 }: { onTrigger: () => void; delayMs?: number }) {
  const handlers = useLongPressSos({ delayMs, onTrigger });
  return (
    <button type="button" data-testid="sos-btn" className={SILENT_SOS_BUTTON_CLASS} {...handlers}>
      sos
    </button>
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function mount(onTrigger: () => void, delayMs = 60) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(<Harness onTrigger={onTrigger} delayMs={delayMs} />); });
  const btn = container.querySelector("[data-testid='sos-btn']") as HTMLElement;
  const fire = (type: string) =>
    act(() => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true });
      btn.dispatchEvent(ev);
    });
  return { btn, fire, unmount: () => { act(() => root.unmount()); container.remove(); } };
}

describe("useLongPressSos", () => {
  afterEach(() => { document.body.innerHTML = ""; });

  it("按满 delay 触发一次", async () => {
    const onTrigger = vi.fn();
    const h = mount(onTrigger);
    h.fire("pointerdown");
    await act(async () => { await sleep(120); });
    expect(onTrigger).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  it("手指抖动（pointermove/pointerleave）不误中断计时", async () => {
    const onTrigger = vi.fn();
    const h = mount(onTrigger);
    h.fire("pointerdown");
    h.fire("pointermove");
    h.fire("pointerleave");
    h.fire("pointermove");
    await act(async () => { await sleep(120); });
    expect(onTrigger).toHaveBeenCalledTimes(1);
    h.unmount();
  });

  it("真松手（pointerup）/pointercancel 在到期前取消，不触发", async () => {
    const onTrigger = vi.fn();
    const h = mount(onTrigger);
    h.fire("pointerdown");
    h.fire("pointerup");
    await act(async () => { await sleep(120); });
    expect(onTrigger).toHaveBeenCalledTimes(0);
    h.fire("pointerdown");
    h.fire("pointercancel");
    await act(async () => { await sleep(120); });
    expect(onTrigger).toHaveBeenCalledTimes(0);
    h.unmount();
  });

  it("contextmenu 被拦截（preventDefault）", () => {
    const h = mount(vi.fn());
    const ev = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    act(() => { h.btn.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    h.unmount();
  });

  it("卸载后计时器清理，到期不再触发", async () => {
    const onTrigger = vi.fn();
    const h = mount(onTrigger);
    h.fire("pointerdown");
    h.unmount();
    await act(async () => { await sleep(120); });
    expect(onTrigger).toHaveBeenCalledTimes(0);
  });
});

describe("SILENT_SOS_BUTTON_CLASS 防劫持样式", () => {
  it("select-none / touch-none / -webkit-touch-callout:none / -webkit-user-select:none 齐全", () => {
    expect(SILENT_SOS_BUTTON_CLASS).toContain("select-none");
    expect(SILENT_SOS_BUTTON_CLASS).toContain("touch-none");
    expect(SILENT_SOS_BUTTON_CLASS).toContain("[-webkit-touch-callout:none]");
    expect(SILENT_SOS_BUTTON_CLASS).toContain("[-webkit-user-select:none]");
  });
});
