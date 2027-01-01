// @vitest-environment jsdom
/** 第2-2B刀行前确认卡考卷：展示时段/边界/禁忌、服务方点击确认防连点、已确认回显。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PreVisitConfirmCard from "./PreVisitConfirmCard";

const data = {
  preVisitConfirm: null,
  appointment: { startAt: "2026-12-21T09:00:00.000Z", endAt: "2026-12-21T11:00:00.000Z" },
  tabooSummary: "忌油漆味；夜里不要开强光",
};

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

describe("PreVisitConfirmCard", () => {
  it("展示预约时段、破冰边界与禁忌摘要", () => {
    mount(<PreVisitConfirmCard contractId="ct1" isProvider={false} data={data} />);
    expect(container.textContent).toContain("行前确认");
    expect(container.textContent).toContain("忌油漆味");
    expect(container.textContent).toContain("不垫资");
    expect(container.textContent).toContain("120");
    expect(container.textContent).toContain("尚未完成行前确认");
    expect(container.querySelector('[data-testid="previsit-confirm-btn"]')).toBeNull();
  });

  it("服务方点击确认：防连点只发一次，成功切已确认回执", async () => {
    let resolveFetch: ((v: unknown) => void) | null = null;
    const fetchMock = vi.fn(() => new Promise((resolve) => { resolveFetch = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    mount(<PreVisitConfirmCard contractId="ct1" isProvider data={data} />);
    const btn = container.querySelector('[data-testid="previsit-confirm-btn"]') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    await act(async () => { btn.click(); btn.click(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain("/pre-visit-confirm");
    await act(async () => {
      resolveFetch?.({
        ok: true,
        json: async () => ({ preVisitConfirm: { confirmedAt: "2026-12-20T08:00:00.000Z", ackBoundaries: true } }),
      });
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="previsit-confirmed"]')?.textContent).toContain("已确认按时赴约");
    expect(container.querySelector('[data-testid="previsit-confirm-btn"]')).toBeNull();
  });

  it("initialConfirmedAt 已确认时直接回显回执", () => {
    mount(<PreVisitConfirmCard contractId="ct1" isProvider={false} initialConfirmedAt="2026-12-20T08:00:00.000Z" />);
    expect(container.querySelector('[data-testid="previsit-confirmed"]')).toBeTruthy();
  });
});
