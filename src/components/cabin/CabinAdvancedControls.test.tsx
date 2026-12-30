// @vitest-environment jsdom
/** 根治第3刀考卷：纯线上隐藏天气补贴、个性化标题大白话、贴心约定标签可点回调。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import CabinAdvancedControls from "./CabinAdvancedControls";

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
});

function controls(overrides: Partial<React.ComponentProps<typeof CabinAdvancedControls>> = {}) {
  return (
    <CabinAdvancedControls
      advancedEffectiveOpen
      advancedActive={false}
      onToggleAdvanced={vi.fn()}
      severeWeather={false}
      onSevereWeatherChange={vi.fn()}
      features={{ multiSeatScene: false, buddyScene: false }}
      topologyMode="one_to_one"
      onTopologyModeChange={vi.fn()}
      topologyOpen={false}
      onToggleTopology={vi.fn()}
      providerSlotsDraft="2"
      onProviderSlotsDraftChange={vi.fn()}
      isRepairishDraft={false}
      materialMode="all_inclusive"
      onMaterialModeChange={vi.fn()}
      inspectionFeeDraft="50"
      onInspectionFeeDraftChange={vi.fn()}
      rebookTarget={null}
      onClearRebookTarget={vi.fn()}
      preAuthorized={false}
      onPreAuthorizedChange={vi.fn()}
      quoteMode="A1"
      recurringOn={false}
      onRecurringOnChange={vi.fn()}
      recurringFreq="weekly"
      onRecurringFreqChange={vi.fn()}
      recurringCycles={4}
      onRecurringCyclesChange={vi.fn()}
      preauthConfirmOpen={false}
      onPreauthConfirmCancel={vi.fn()}
      onPreauthConfirm={vi.fn()}
      {...overrides}
    />
  );
}

describe("CabinAdvancedControls 根治第3刀", () => {
  it("纯线上隐藏天气补贴，线下显示雨雪/高温天气补贴", () => {
    const online = mount(controls({ deliveryMode: "online" }));
    expect(online.textContent).toContain("个性化特别约定（可按需勾选）");
    expect(online.querySelector('[data-testid="severe-weather-toggle"]')).toBeNull();

    const onsite = mount(controls({ deliveryMode: "onsite" }));
    expect(onsite.querySelector('[data-testid="severe-weather-toggle"]')).not.toBeNull();
    expect(onsite.textContent).toContain("雨雪/高温天气补贴");
  });

  it("贴心约定标签点击回调（含选中态）", () => {
    const onToggle = vi.fn();
    const promise = "先看一版预览，确认后再定终稿";
    const c = mount(controls({
      deliveryMode: "online",
      smartPromises: [promise],
      selectedSmartPromises: [promise],
      onToggleSmartPromise: onToggle,
    }));
    const chip = c.querySelector('[data-testid="smart-promise-chip"]') as HTMLButtonElement | null;
    expect(chip).not.toBeNull();
    expect(chip?.getAttribute("aria-pressed")).toBe("true");
    act(() => { chip?.click(); });
    expect(onToggle).toHaveBeenCalledWith(promise);
  });
});
