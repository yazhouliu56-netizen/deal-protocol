// @vitest-environment jsdom
/** UI 第 3 刀考卷：大厅绩效冲刺窄条门控 + 模块级防重（进入大厅最多请求 1 次）。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PLATFORM_FEATURES } from "@/lib/platform/features";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = [];

function mount(el: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(el); });
  mounted.push({ root, container });
  return container;
}

let weekCalls = 0;
function stubFetch(features: Record<string, boolean>) {
  weekCalls = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    const u = String(url);
    if (u.includes("/api/feedback/week-summary")) {
      weekCalls += 1;
      return { ok: true, json: async () => ({ perf: { expectedRatePct: 12.5, myPerfectCount: 3, anonymousTop: [] } }) };
    }
    return { ok: true, json: async () => ({ features }) };
  }));
}

beforeEach(() => {
  vi.resetModules();
  delete (window as unknown as { __otoE2E__?: boolean }).__otoE2E__;
});

afterEach(() => {
  for (const m of mounted.splice(0)) {
    act(() => m.root.unmount());
    m.container.remove();
  }
  vi.unstubAllGlobals();
  delete (window as unknown as { __otoE2E__?: boolean }).__otoE2E__;
});

describe("HallPerfSprintStrip", () => {
  it("perfIncentiveEntry 关闭时不渲染且零请求 week-summary", async () => {
    stubFetch({ ...DEFAULT_PLATFORM_FEATURES });
    const { default: Strip } = await import("./HallPerfSprintStrip");
    const c = mount(<Strip />);
    await act(async () => { await wait(40); });
    expect(c.querySelector('[data-testid="hall-perf-sprint-strip"]')).toBeNull();
    expect(weekCalls).toBe(0);
  });

  it("开启时渲染窄条且两次挂载只请求一次（模块级防重）", async () => {
    stubFetch({ ...DEFAULT_PLATFORM_FEATURES, perfIncentiveEntry: true });
    const { default: Strip } = await import("./HallPerfSprintStrip");
    const c1 = mount(<Strip />);
    await act(async () => { await wait(40); });
    const c2 = mount(<Strip />);
    await act(async () => { await wait(40); });
    expect(c1.querySelector('[data-testid="hall-perf-sprint-strip"]')?.textContent).toContain("本周质量绩效冲刺");
    expect(c1.querySelector('[data-testid="hall-perf-sprint-rate"]')?.textContent).toContain("12.5%");
    expect(c2.querySelector('[data-testid="hall-perf-sprint-strip"]')).not.toBeNull();
    expect(weekCalls).toBe(1);
  });
});
