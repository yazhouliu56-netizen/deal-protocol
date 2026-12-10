// @vitest-environment jsdom
/** 4B AI 进度卡考卷：步骤文案与预计提示渲染（计时推进由真实毫秒差驱动，首帧第 1 步进行中）。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import AiProgressCard from "./AiProgress";

const mounted: Array<{ root: ReturnType<typeof createRoot>; container: HTMLDivElement }> = [];

function mount(el: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(el);
  });
  mounted.push({ root, container });
  return container;
}

afterEach(() => {
  for (const m of mounted.splice(0)) {
    act(() => m.root.unmount());
    m.container.remove();
  }
});

describe("AiProgressCard", () => {
  it("渲染全部步骤与预计提示", () => {
    const c = mount(
      <AiProgressCard steps={["读取需求动态条款", "匹配行业保障规范", "正在撰写专属《智能协议》…"]} />,
    );
    const card = c.querySelector('[data-testid="ai-progress"]');
    expect(card).not.toBeNull();
    expect(card!.textContent).toContain("读取需求动态条款");
    expect(card!.textContent).toContain("匹配行业保障规范");
    expect(card!.textContent).toContain("撰写专属《智能协议》");
    expect(card!.textContent).toContain("预计 3~5 秒，请勿重复点击");
  });

  it("自定义预计文案生效（技能预审口径）", () => {
    const c = mount(
      <AiProgressCard
        steps={["提炼技能标签", "评估风险等级", "生成准入结论"]}
        estimateText="AI 预审中，通常几秒完成"
      />,
    );
    expect(c.querySelector('[data-testid="ai-progress"]')!.textContent).toContain("AI 预审中");
  });
});
