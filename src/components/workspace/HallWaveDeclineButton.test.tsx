// @vitest-environment jsdom
/** 第1B刀考卷：优先派单标记 + 暂不接按钮（点后调 /decline、防连点、成功切已跳过、失败温和提示）。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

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

afterEach(() => {
  for (const m of mounted.splice(0)) {
    act(() => m.root.unmount());
    m.container.remove();
  }
  vi.unstubAllGlobals();
});

describe("HallWaveDeclineButton（第1B刀）", () => {
  it("非 Wave1 候选且未拒单 → 零渲染", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) })));
    const { default: Btn } = await import("./HallWaveDeclineButton");
    const c = mount(<Btn demandId="dem-1" isWave1Candidate={false} hasDeclinedWave1={false} />);
    expect(c.querySelector('[data-testid="hall-wave-decline-btn"]')).toBeNull();
    expect(c.textContent).toBe("");
  });

  it("Wave1 未拒单 → 显示优先派单与暂不接，点击调 /decline 成功后切已跳过", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, recorded: true, wave2Advanced: false }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const { default: Btn } = await import("./HallWaveDeclineButton");
    const c = mount(<Btn demandId="dem-1" isWave1Candidate hasDeclinedWave1={false} />);
    expect(c.querySelector('[data-testid="hall-wave1-badge"]')?.textContent).toContain("优先派单");
    const btn = c.querySelector<HTMLButtonElement>('[data-testid="hall-wave-decline-btn"]');
    expect(btn?.textContent).toContain("暂不接");
    await act(async () => { btn?.click(); await wait(20); });
    expect(fetchMock).toHaveBeenCalledWith("/api/demands/dem-1/decline", { method: "POST" });
    expect(c.querySelector('[data-testid="hall-wave-decline-btn"]')).toBeNull();
    expect(c.querySelector('[data-testid="hall-wave-declined"]')?.textContent).toContain("已跳过，已推给下一批接单人");
  });

  it("防连点：请求未返回时按钮禁用且二次点击不重复请求", async () => {
    let resolveFetch: ((v: unknown) => void) | null = null;
    const fetchMock = vi.fn(() => new Promise((resolve) => { resolveFetch = resolve; }));
    vi.stubGlobal("fetch", fetchMock);
    const { default: Btn } = await import("./HallWaveDeclineButton");
    const c = mount(<Btn demandId="dem-1" isWave1Candidate hasDeclinedWave1={false} />);
    const btn = c.querySelector<HTMLButtonElement>('[data-testid="hall-wave-decline-btn"]');
    act(() => { btn?.click(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(c.querySelector<HTMLButtonElement>('[data-testid="hall-wave-decline-btn"]')?.disabled).toBe(true);
    act(() => { c.querySelector<HTMLButtonElement>('[data-testid="hall-wave-decline-btn"]')?.click(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveFetch?.({ ok: true, json: async () => ({ ok: true, recorded: true, wave2Advanced: false }) });
      await wait(20);
    });
    expect(c.querySelector('[data-testid="hall-wave-declined"]')?.textContent).toContain("已跳过");
  });

  it("调用失败 → 温和中文错误提示且按钮恢复可点", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 500, json: async () => ({ ok: false, code: "DECLINE_FAILED" }) })));
    const { default: Btn } = await import("./HallWaveDeclineButton");
    const c = mount(<Btn demandId="dem-1" isWave1Candidate hasDeclinedWave1={false} />);
    await act(async () => {
      c.querySelector<HTMLButtonElement>('[data-testid="hall-wave-decline-btn"]')?.click();
      await wait(20);
    });
    expect(c.querySelector('[data-testid="hall-wave-decline-error"]')?.textContent).toContain("暂不接失败，请稍后再试");
    expect(c.querySelector<HTMLButtonElement>('[data-testid="hall-wave-decline-btn"]')?.disabled).toBe(false);
  });

  it("已拒单入场（hasDeclinedWave1）→ 直显已跳过无按钮", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) })));
    const { default: Btn } = await import("./HallWaveDeclineButton");
    const c = mount(<Btn demandId="dem-1" isWave1Candidate={false} hasDeclinedWave1 />);
    expect(c.querySelector('[data-testid="hall-wave-declined"]')?.textContent).toContain("已跳过，已推给下一批接单人");
    expect(c.querySelector('[data-testid="hall-wave-decline-btn"]')).toBeNull();
  });
});
