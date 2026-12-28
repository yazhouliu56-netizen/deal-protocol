// @vitest-environment jsdom
/**
 * 第5刀第三入口参数对齐考卷：OrderFulfillmentClient 长按推进必须带定位/核销码/初态互认参数，
 * 陪诊单未勾互认时拦截（不发 status 请求），勾选后放行——与主合同页同口径，杜绝旁路。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/dynamic", () => ({
  default: () => () => null,
}));
vi.mock("@/components/guard/GuardStrip", () => ({ default: () => null }));
vi.mock("@/base/platform/toast", () => ({ toast: vi.fn() }));
vi.mock("@/lib/supabase-browser", () => ({
  getBrowserSupabase: () => ({
    channel: () => {
      const chain: Record<string, unknown> = {
        on: () => chain,
        subscribe: () => chain,
      };
      return chain;
    },
    removeChannel: () => {},
  }),
}));

const mutationState = vi.hoisted(() => ({ fn: null as ((d: unknown) => Promise<unknown>) | null }));
vi.mock("@/hooks/useFulfillmentMutation", () => ({
  useFulfillmentMutation: (_key: string, fn: (d: unknown) => Promise<unknown>) => {
    mutationState.fn = fn;
    return { execute: async (data: unknown) => mutationState.fn!(data) };
  },
}));

import OrderFulfillmentClient, { type DemandDetail } from "./OrderFulfillmentClient";

const fetchCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function mount(demand: DemandDetail) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<OrderFulfillmentClient initialDemand={demand} providerId="p1" />);
  });
  const longPress = async () => {
    const btn = container.querySelector(".duo-3d-button") as HTMLElement;
    expect(btn).not.toBeNull();
    await act(async () => {
      btn.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      await sleep(1600);
    });
  };
  return {
    container,
    longPress,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

const baseDemand: DemandDetail = {
  id: "d1",
  title: "日常保洁",
  price: 200,
  status: "DEPARTED",
  latitude: 30.5728,
  longitude: 104.0668,
};

describe("OrderFulfillmentClient 参数对齐（第5刀）", () => {
  beforeEach(() => {
    fetchCalls.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { body?: string }) => {
        fetchCalls.push({ url: String(url), body: init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {} });
        return { ok: true, json: async () => ({ success: true, updatedStatus: "ARRIVED" }) };
      }),
    );
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.unstubAllGlobals();
  });

  it("陪诊单未勾初态互认：长按拦截（status 请求不发出）", async () => {
    const h = mount({ ...baseDemand, title: "陪诊护工半天" });
    expect(h.container.querySelector("[data-testid='eldercare-health-confirm']")).not.toBeNull();
    await h.longPress();
    expect(fetchCalls).toHaveLength(0);
    h.unmount();
  });

  it("陪诊单勾选后长按放行：请求体带 eldercareHealthConfirmed=true", async () => {
    const h = mount({ ...baseDemand, title: "陪诊护工半天" });
    const box = h.container.querySelector("[data-testid='eldercare-health-confirm']") as HTMLInputElement;
    act(() => {
      box.click();
    });
    await h.longPress();
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].body.nextStatus).toBe("ARRIVED");
    expect(fetchCalls[0].body.eldercareHealthConfirmed).toBe(true);
    h.unmount();
  });

  it("ARRIVED 态显示核销码输入，填写后开工请求带 arrivalCode", async () => {
    const h = mount({ ...baseDemand, status: "ARRIVED" });
    const input = h.container.querySelector("[data-testid='arrival-code-input']") as HTMLInputElement;
    expect(input).not.toBeNull();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "9876");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await h.longPress();
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].body.nextStatus).toBe("STARTED");
    expect(fetchCalls[0].body.arrivalCode).toBe("9876");
    h.unmount();
  });
});
