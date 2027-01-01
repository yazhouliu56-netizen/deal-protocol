// @vitest-environment jsdom
/** 第2A刀考卷：大厅家庭禁忌徽标（脱敏文案展示、空数组零渲染、余量计数）。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import HallTaboosBadge from "./HallTaboosBadge";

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

describe("HallTaboosBadge（第2A刀）", () => {
  it("有脱敏禁忌时展示前两段与余量计数", () => {
    const c = mount(<HallTaboosBadge taboos={["忌油漆味", "怕猫毛", "不接受推销"]} demandId="d1" />);
    const el = c.querySelector('[data-testid="hall-household-taboos-d1"]');
    expect(el?.textContent).toContain("家庭禁忌：忌油漆味；怕猫毛");
    expect(el?.textContent).toContain("等3项");
  });

  it("空数组/缺省零渲染", () => {
    const c1 = mount(<HallTaboosBadge taboos={[]} demandId="d1" />);
    expect(c1.textContent).toBe("");
    const c2 = mount(<HallTaboosBadge />);
    expect(c2.textContent).toBe("");
  });
});
