// @vitest-environment jsdom
/** 第5刀初态互认条考卷：陪诊单渲染必勾项、勾选回抛、非陪诊单零渲染、可选现场照上传。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const uploadMock = vi.hoisted(() => vi.fn(async () => "https://cdn.example.com/site.jpg"));
vi.mock("@/lib/upload", () => ({ uploadPhotoWithRetry: uploadMock }));

import EldercareArrivalHealthCheck from "./EldercareArrivalHealthCheck";

function mount(props: { title: string; onChange: (v: { confirmed: boolean; photoUrl: string | null }) => void }) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<EldercareArrivalHealthCheck demandId="d1" title={props.title} onChange={props.onChange} />);
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("EldercareArrivalHealthCheck", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    uploadMock.mockClear();
  });

  it("陪诊单：显示必勾项（意识清醒、行动平稳），勾选后回抛 confirmed", () => {
    const onChange = vi.fn();
    const h = mount({ title: "陪诊去医院半天", onChange });
    const box = h.container.querySelector("[data-testid='eldercare-health-confirm']") as HTMLInputElement;
    expect(box).not.toBeNull();
    expect(h.container.textContent).toContain("意识清醒");
    expect(h.container.textContent).toContain("行动平稳");
    act(() => {
      box.click();
    });
    expect(onChange).toHaveBeenLastCalledWith({ confirmed: true, photoUrl: null });
    h.unmount();
  });

  it("非陪诊单（日常保洁）：零渲染零感知", () => {
    const h = mount({ title: "日常保洁两小时", onChange: vi.fn() });
    expect(h.container.querySelector("[data-testid='eldercare-health-check']")).toBeNull();
    expect(h.container.textContent).toBe("");
    h.unmount();
  });

  it("可选现场照：选图上传成功后回抛 photoUrl 并展示预览", async () => {
    const onChange = vi.fn();
    const h = mount({ title: "适老陪伴", onChange });
    const input = h.container.querySelector("input[type='file']") as HTMLInputElement;
    expect(input).not.toBeNull();
    const file = new File(["x"], "site.jpg", { type: "image/jpeg" });
    Object.defineProperty(input, "files", { value: [file] });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ photoUrl: "https://cdn.example.com/site.jpg" }),
    );
    expect(h.container.querySelector("[data-testid='eldercare-photo-remove']")).not.toBeNull();
    h.unmount();
  });
});
