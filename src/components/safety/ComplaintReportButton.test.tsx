// @vitest-environment jsdom
/** 第3A刀考卷：投诉举报按钮+弹窗（校验/严重提示/成功回执/防连点）。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import ComplaintReportButton from "./ComplaintReportButton";

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = [];
function mount(el: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(el);
  });
  mounted.push({ root, container });
  return container;
}
afterEach(() => {
  for (const m of mounted.splice(0)) {
    act(() => m.root.unmount());
    m.container.remove();
  }
  vi.restoreAllMocks();
});

function clickBtn(c: HTMLElement, testid: string) {
  const b = c.querySelector(`[data-testid="${testid}"]`) as HTMLButtonElement | null;
  if (!b) throw new Error(`button not found: ${testid}`);
  act(() => {
    b.click();
  });
  return b;
}

function setValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  act(() => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("ComplaintReportButton（第3A刀）", () => {
  it("无目标用户时不渲染按钮", () => {
    const c = mount(<ComplaintReportButton targetUserId={null} />);
    expect(c.querySelector('[data-testid="complaint-report-btn"]')).toBeNull();
  });

  it("打开弹窗、严重类别提示、短说明校验拦截不发请求", () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
    vi.stubGlobal("fetch", fetchMock);
    const c = mount(<ComplaintReportButton targetUserId="target-1" contractId="contract-1" />);
    clickBtn(c, "complaint-report-btn");
    const select = c.querySelector('[data-testid="complaint-category-select"]') as HTMLSelectElement;
    expect(select).toBeTruthy();
    setValue(select, "harassment_safety");
    const warn = c.querySelector('[data-testid="complaint-high-warning"]');
    expect(warn?.textContent).toContain("暂停对方接单");
    const reason = c.querySelector('[data-testid="complaint-reason-input"]') as HTMLTextAreaElement;
    setValue(reason, "短");
    clickBtn(c, "complaint-submit-btn");
    expect(c.querySelector('[data-testid="complaint-form-error"]')?.textContent).toContain("至少");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("提交成功回执（含先封提示）且防连点只发一次", async () => {
    let resolveFetch: ((v: unknown) => void) | null = null;
    const fetchMock = vi.fn((_url: string, _init?: RequestInit) =>
      new Promise<unknown>((resolve) => {
        resolveFetch = resolve as (v: unknown) => void;
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const c = mount(<ComplaintReportButton targetUserId="target-1" contractId="contract-1" />);
    clickBtn(c, "complaint-report-btn");
    setValue(c.querySelector('[data-testid="complaint-category-select"]') as HTMLSelectElement, "harassment_safety");
    setValue(
      c.querySelector('[data-testid="complaint-reason-input"]') as HTMLTextAreaElement,
      "对方在服务中多次言语骚扰纠缠不放",
    );
    const submit = clickBtn(c, "complaint-submit-btn");
    act(() => {
      submit.click();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as Record<string, string>;
    expect(body.targetUserId).toBe("target-1");
    expect(body.category).toBe("harassment_safety");
    expect(body.contractId).toBe("contract-1");

    await act(async () => {
      resolveFetch?.({
        ok: true,
        json: async () => ({ ok: true, complaintId: "complaint-1", severity: "high", autoFrozen: true }),
      });
      await Promise.resolve();
    });
    const ok = c.querySelector('[data-testid="complaint-success"]');
    expect(ok?.textContent).toContain("已提交");
    expect(ok?.textContent).toContain("暂停");
  });
});
