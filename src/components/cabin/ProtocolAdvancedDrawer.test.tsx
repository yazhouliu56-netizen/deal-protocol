// @vitest-environment jsdom
/** 第2A刀考卷：高级抽屉 multiple 槽位预设多选 + 自定义叠加（不互覆盖）。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProtocolAdvancedDrawer from "./ProtocolAdvancedDrawer";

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

function clickBtn(c: HTMLElement, label: string) {
  const b = [...c.querySelectorAll("button")].find((x) => x.textContent?.trim() === label);
  if (!b) throw new Error(`button not found: ${label}`);
  act(() => { (b as HTMLButtonElement).click(); });
}

describe("ProtocolAdvancedDrawer 多选禁忌（第2A刀）", () => {
  it("点预设保留已有自定义段；加入自定义保留已有预设段", () => {
    const onGuidedChange = vi.fn();
    const c = mount(
      <ProtocolAdvancedDrawer
        sceneKind="home"
        open
        liveProtocolPreview={null}
        budgetYuan={200}
        onBudgetChange={vi.fn()}
        staged={false}
        stages={[]}
        stageSum={0}
        stagesValid={false}
        onStagesChange={vi.fn()}
        guidedFields={[{
          key: "home_rules", question: "居家禁忌", widget: "chips", multiple: true,
          options: ["优先同性别服务者", "家中有宠物"], required: false,
          value: "家中有宠物；自定义备注",
        }]}
        onGuidedChange={onGuidedChange}
      />,
    );
    expect(c.querySelector('[data-testid="drawer-multi-guided"]')).not.toBeNull();
    clickBtn(c, "优先同性别服务者");
    expect(onGuidedChange).toHaveBeenCalledWith("home_rules", "家中有宠物；自定义备注；优先同性别服务者");
    const input = c.querySelector('input[aria-label="自定义居家禁忌"]') as HTMLInputElement;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "怕油漆味");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    clickBtn(c, "加入自定义");
    expect(onGuidedChange).toHaveBeenCalledWith("home_rules", "家中有宠物；自定义备注；怕油漆味");
  });

  it("无 multiple 引导字段时不渲染多选区", () => {
    const c = mount(
      <ProtocolAdvancedDrawer
        sceneKind="home"
        open
        liveProtocolPreview={null}
        budgetYuan={200}
        onBudgetChange={vi.fn()}
        staged={false}
        stages={[]}
        stageSum={0}
        stagesValid={false}
        onStagesChange={vi.fn()}
        guidedFields={[{ key: "scope", question: "范围", options: [], required: true, value: "" }]}
        onGuidedChange={vi.fn()}
      />,
    );
    expect(c.querySelector('[data-testid="drawer-multi-guided"]')).toBeNull();
  });

  it("第3-2刀：参考价区旁展示四维档位小标签", () => {
    const c = mount(
      <ProtocolAdvancedDrawer
        sceneKind="home"
        open
        liveProtocolPreview={null}
        budgetYuan={180}
        onBudgetChange={vi.fn()}
        staged={false}
        stages={[]}
        stageSum={0}
        stagesValid={false}
        onStagesChange={vi.fn()}
        guidedFields={[]}
        onGuidedChange={vi.fn()}
        priceSuggestion={{
          minYuan: 120, maxYuan: 330, recommendedYuan: 180, floorYuan: 60,
          basis: ["基础家政保洁 ¥180"],
          difficultyTier: "L2", tierLabel: "L2 专注 · 标准套餐", billingStyle: "duration_package",
        }}
      />,
    );
    expect(c.querySelector('[data-testid="drawer-tier-label"]')?.textContent).toContain("L2 专注 · 标准套餐");
    expect(c.querySelector('[data-testid="price-suggestion"]')?.textContent).toContain("AI 参考价");
  });
});
