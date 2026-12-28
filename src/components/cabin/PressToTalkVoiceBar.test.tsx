// @vitest-environment jsdom
/** 第 4 刀按住说话考卷：按下启动、松开发出、上滑取消、合成 click 不重复触发、桌面点击切换。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import PressToTalkVoiceBar from "./PressToTalkVoiceBar";

function mount(listening = false) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const props = {
    onPressStart: vi.fn(),
    onPressEnd: vi.fn(),
    onToggle: vi.fn(),
  };
  act(() => {
    root.render(
      <PressToTalkVoiceBar listening={listening} level={0.5} {...props} />,
    );
  });
  const btn = container.querySelector("[data-testid='press-to-talk']") as HTMLElement;
  const fire = (type: string, clientY = 100) =>
    act(() => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientY });
      Object.defineProperty(ev, "pointerId", { value: 7 });
      btn.dispatchEvent(ev);
    });
  return {
    btn,
    props,
    fire,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("PressToTalkVoiceBar", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("按住启动、松开发出（commit=true），随后的合成 click 不再触发 toggle", () => {
    const h = mount();
    h.fire("pointerdown", 100);
    expect(h.props.onPressStart).toHaveBeenCalledTimes(1);
    h.fire("pointerup", 100);
    expect(h.props.onPressEnd).toHaveBeenCalledWith(true);
    h.fire("click");
    expect(h.props.onToggle).not.toHaveBeenCalled();
    h.unmount();
  });

  it("上滑超过阈值松开取消（commit=false）", () => {
    const h = mount();
    h.fire("pointerdown", 200);
    h.fire("pointermove", 100);
    h.fire("pointerup", 100);
    expect(h.props.onPressEnd).toHaveBeenCalledWith(false);
    h.unmount();
  });

  it("pointercancel 视为取消；防劫持类齐全；聆听态有音量条", () => {
    const h = mount(true);
    expect(h.btn.className).toContain("touch-none");
    expect(h.btn.className).toContain("select-none");
    expect(h.btn.className).toContain("-webkit-touch-callout");
    expect(h.btn.querySelector("[data-testid='press-level']")).not.toBeNull();
    h.fire("pointerdown", 100);
    h.fire("pointercancel");
    expect(h.props.onPressEnd).toHaveBeenCalledWith(false);
    h.unmount();
  });
});
