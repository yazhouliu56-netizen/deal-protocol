// @vitest-environment jsdom
/** 第2-1A刀健康互认卡考卷：真实初态展示 + 买家/代付互认按钮防连点 + 已确认回执。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import EldercareArrivalHealthCard from "./EldercareArrivalHealthCard";

const health = {
  confirmed: true,
  confirmedAt: "2026-12-20T09:00:00Z",
  by: "prov1",
  photoUrl: null,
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

describe("EldercareArrivalHealthCard", () => {
  it("无初态时不渲染", () => {
    mount(<EldercareArrivalHealthCard contractId="ct1" health={null} canAck initialAck={null} />);
    expect(container.textContent).toBe("");
  });

  it("展示初态并确认：连点只发一次请求，成功后显示回执", async () => {
    let resolveFetch: ((v: unknown) => void) | null = null;
    const fetchMock = vi.fn(
      () => new Promise((resolve) => { resolveFetch = resolve; }),
    );
    vi.stubGlobal("fetch", fetchMock);
    mount(<EldercareArrivalHealthCard contractId="ct1" health={health} canAck initialAck={null} />);
    expect(container.textContent).toContain("意识清醒");
    expect(container.textContent).toContain("行动平稳");
    const btn = container.querySelector('[data-testid="eldercare-health-ack-btn"]') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    await act(async () => { btn.click(); btn.click(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain("/arrival-health-ack");
    await act(async () => {
      resolveFetch?.({
        ok: true,
        json: async () => ({ ack: { ack_by: "cust1", ack_role: "customer", ack_at: "2026-12-20T09:30:00Z" } }),
      });
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="eldercare-health-acked"]')?.textContent).toContain("已确认安心");
    expect(container.querySelector('[data-testid="eldercare-health-ack-btn"]')).toBeNull();
  });

  it("已有回执时显示确认角色与时间且无按钮", () => {
    mount(
      <EldercareArrivalHealthCard
        contractId="ct1"
        health={health}
        canAck
        initialAck={{ ack_by: "payer1", ack_role: "payer_admin", ack_at: "2026-12-20T09:30:00Z" }}
      />,
    );
    const acked = container.querySelector('[data-testid="eldercare-health-acked"]');
    expect(acked?.textContent).toContain("代付子女");
    expect(container.querySelector('[data-testid="eldercare-health-ack-btn"]')).toBeNull();
  });
});
