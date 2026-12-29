// @vitest-environment jsdom
/** UI 第 3 刀考卷：72h 助力喜悦回馈卡保留三核心 testid 且受 features 门控。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PLATFORM_FEATURES, ALL_PLATFORM_FEATURES_ON } from "@/lib/platform/features";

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

function stubFetch(features: Record<string, boolean>) {
  vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
    const u = String(url);
    if (u.includes("/api/platform/features")) return { ok: true, json: async () => ({ features }) };
    if (u.includes("/api/contracts/")) return { ok: true, json: async () => ({}) };
    return { ok: true, json: async () => ({}) };
  }));
}

describe("Batch21ContractPanel 72h 喜悦卡", () => {
  it("boost72hEntry 开启（E2E 全开）时喜悦卡三 testid 齐备", async () => {
    (window as unknown as { __otoE2E__?: boolean }).__otoE2E__ = true;
    stubFetch({ ...ALL_PLATFORM_FEATURES_ON });
    const { default: Panel } = await import("./Batch21ContractPanel");
    const c = mount(<Panel contractId="c1" isProvider={false} isCustomer fundStatus="SETTLED" slot="safety" />);
    await act(async () => { await wait(40); });
    expect(c.querySelector('[data-testid="boost-joy-card"]')?.textContent).toContain("分享喜悦领平台回馈");
    expect(c.querySelector('[data-testid="boost-create-btn"]')).not.toBeNull();
    // 服务方守信确认钮仅服务方可见：买家视角不渲染，服务方视角必须保留该 testid
    expect(c.querySelector('[data-testid="boost-confirm-trust-btn"]')).toBeNull();
    const cp = mount(<Panel contractId="c1" isProvider isCustomer={false} fundStatus="SETTLED" slot="safety" />);
    await act(async () => { await wait(20); });
    expect(cp.querySelector('[data-testid="boost-confirm-trust-btn"]')).not.toBeNull();
    // 分享链接在开启成功后才出现（未开启时不存在属预期）
    expect(c.querySelector('[data-testid="boost-share-link"]')).toBeNull();
  });

  it("boost72hEntry 关闭时不渲染喜悦卡（问卷区仍在）", async () => {
    stubFetch({ ...DEFAULT_PLATFORM_FEATURES });
    const { default: Panel } = await import("./Batch21ContractPanel");
    const c = mount(<Panel contractId="c1" isProvider={false} isCustomer fundStatus="SETTLED" slot="safety" />);
    await act(async () => { await wait(40); });
    expect(c.querySelector('[data-testid="boost-joy-card"]')).toBeNull();
    expect(c.querySelector('[data-testid="boost-create-btn"]')).toBeNull();
    expect(c.querySelector('[data-testid="reuse-survey-yes"]')).not.toBeNull();
  });
});
