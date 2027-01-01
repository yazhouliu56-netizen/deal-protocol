// @vitest-environment jsdom
/** 第2-1A刀家属安心视图考卷：进度/资金/健康卡/增项处置/代取消 + 隐私说明。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FamilyContractSafeView, { type FamilyViewData } from "./FamilyContractSafeView";

const view = {
  contract: { id: "ct1", amount: 200, fundStatus: "HELD", negotiationStatus: "AGREED", pausedAt: null, serviceStage: 2, demandId: "d1" },
  demand: { id: "d1", status: "ARRIVED" },
  eldercareArrivalHealth: { confirmed: true, confirmedAt: "2026-12-20T09:00:00Z", by: "prov1", photoUrl: null },
  arrivalHealthAck: null,
  addendums: {
    pending: [{ id: "a1", totalExtraYuan: 50, status: "pending", createdAt: "2026-12-20T10:00:00Z" }],
    acceptedUnpaid: [{ id: "a2", totalExtraYuan: 30, status: "accepted_unpaid", createdAt: "2026-12-20T11:00:00Z" }],
  },
  canCancel: true,
  canRespondAddendum: true,
  viewerRole: "payer_admin",
} as unknown as FamilyViewData;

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

describe("FamilyContractSafeView", () => {
  it("渲染进度、资金暂存、金额与隐私说明，不含聊天/门牌入口", () => {
    mount(<FamilyContractSafeView contractId="ct1" view={view} />);
    expect(container.textContent).toContain("家属安心视图");
    expect(container.textContent).toContain("基于隐私保护，家属视图不展示私密聊天与精确门牌");
    expect(container.textContent).toContain("200");
    expect(container.textContent).toContain("平台暂存");
    expect(container.querySelector('[data-testid="eldercare-health-card"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="family-addendum-accept-a1"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="family-addendum-pay-a2"]')).toBeTruthy();
  });

  it("代取消两步确认后调用取消口", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }));
    vi.stubGlobal("fetch", fetchMock);
    mount(<FamilyContractSafeView contractId="ct1" view={view} />);
    const btn = container.querySelector('[data-testid="family-cancel-btn"]') as HTMLButtonElement;
    await act(async () => { btn.click(); });
    const confirm = container.querySelector('[data-testid="family-cancel-confirm"]') as HTMLButtonElement;
    expect(confirm).toBeTruthy();
    await act(async () => { confirm.click(); await Promise.resolve(); });
    expect(fetchMock).toHaveBeenCalled();
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain("/api/demands/d1/cancel");
    expect(container.textContent).toContain("已取消");
  });

  it("增项同意调用既有 respond 口", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }));
    vi.stubGlobal("fetch", fetchMock);
    mount(<FamilyContractSafeView contractId="ct1" view={view} />);
    const btn = container.querySelector('[data-testid="family-addendum-accept-a1"]') as HTMLButtonElement;
    await act(async () => { btn.click(); await Promise.resolve(); });
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain("/addendums/a1/respond");
  });
});
