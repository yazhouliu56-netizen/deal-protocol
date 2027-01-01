// @vitest-environment jsdom
/** 第2-4B刀安全撤离卡考卷：折叠展开、类别/说明校验、防连点与上报回执。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SafetyAbortCard from "./SafetyAbortCard";

let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});
afterEach(() => {
  container.remove();
  vi.unstubAllGlobals();
});

function mount(ui: React.ReactNode) {
  const root = createRoot(container);
  act(() => { root.render(ui); });
  return root;
}

function setTextarea(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("SafetyAbortCard", () => {
  it("默认折叠只有按钮，展开后出现类别与说明并提示不扣分", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({}) })));
    mount(<SafetyAbortCard contractId="ct1" />);
    expect(container.querySelector('[data-testid="safety-abort-toggle"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="safety-abort-category"]')).toBeNull();

    await act(async () => {
      (container.querySelector('[data-testid="safety-abort-toggle"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="safety-abort-category"]')).toBeTruthy();
    expect(container.textContent).toContain("不扣除您的信用分");
    expect(container.textContent).toContain("双向隔离");
  });

  it("说明过短校验不发请求；合法提交防连点只发一次并切已上报回执", async () => {
    let resolveFetch: ((v: unknown) => void) | null = null;
    const fetchMock = vi.fn(() => new Promise((resolve) => { resolveFetch = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    mount(<SafetyAbortCard contractId="ct1" />);
    await act(async () => {
      (container.querySelector('[data-testid="safety-abort-toggle"]') as HTMLButtonElement).click();
    });

    const reasonEl = container.querySelector('[data-testid="safety-abort-reason"]') as HTMLTextAreaElement;
    setTextarea(reasonEl, "短");
    await act(async () => {
      (container.querySelector('[data-testid="safety-abort-submit"]') as HTMLButtonElement).click();
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.textContent).toContain("至少填写 4");

    setTextarea(reasonEl, "买家出言威胁并堵门，我需要立刻撤离现场");
    await act(async () => {
      const btn = container.querySelector('[data-testid="safety-abort-submit"]') as HTMLButtonElement;
      btn.click();
      btn.click();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const sentInit = (fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1];
    const sentBody = JSON.parse(sentInit.body) as Record<string, unknown>;
    expect(sentBody.category).toBeTruthy();
    expect(String(sentBody.reason)).toContain("威胁");

    await act(async () => {
      resolveFetch?.({ ok: true, json: async () => ({ ok: true, paused: true }) });
      await Promise.resolve();
    });
    await flush();
    expect(container.querySelector('[data-testid="safety-abort-success"]')?.textContent).toContain("已上报");
    expect(container.querySelector('[data-testid="safety-abort-submit"]')).toBeNull();
  });
});
