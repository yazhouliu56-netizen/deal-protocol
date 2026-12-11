// @vitest-environment jsdom
/** 6 批契约卡考卷：80% 人话卡片四块 + 折叠全文默认收起 + 分期金额确定性折算。 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProtocolPreviewCard from "./ProtocolPreviewCard";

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

const props = {
  draft: { category: "装修维修", time: "下周六上午", area: "海淀区某小区", budgetYuan: 5000, note: "" },
  domainProfile: { scene: "装修维修", focusTags: ["包工包料确认", "质保尾款"] },
  guidedFields: [
    { key: "materials", question: "包工包料还是只做人工？", options: ["包工包料"], required: true, value: "包工包料", widget: "chips" as const },
  ],
  stages: [
    { title: "隐蔽验收", weightPct: 50, acceptance: "隐蔽工程拍照验收" },
    { title: "完工交付", weightPct: 50, acceptance: "整体完工确认" },
  ],
  liveProtocolPreview: {
    title: "装修维修 · 智能协议草案",
    responsibilities: ["封板前须验收确认"],
    acceptanceRules: ["专属验收规则XYZ：闭水试验通过"],
    breachNotes: ["工期延误按约定赔付"],
  },
  photoFacts: ["墙面霉斑明显"],
  missingLabels: [] as string[],
  publishing: false,
  onStagesChange: vi.fn(),
  onConfirm: vi.fn(),
};

describe("ProtocolPreviewCard 80/20", () => {
  it("四块人话卡片齐全 + 分期金额折算 + 照片提示", () => {
    const c = mount(<ProtocolPreviewCard {...props} />);
    const t = c.textContent ?? "";
    expect(t).toContain("交付清单与核心要求");
    expect(t).toContain("时间与地点约定");
    expect(t).toContain("金额与分期验收");
    expect(t).toContain("行业保障与违约赔付");
    expect(t).toContain("包工包料确认");
    expect(t).toContain("¥2,500".replace(",", "")); // ¥2500 确定性折算
    expect(t).toContain("墙面霉斑明显");
    expect(t).toContain("完工现场对比照片");
    expect(t).toContain("平台全款担保");
  });

  it("全文默认折叠，点开才见专属验收规则，再点收起", () => {
    const c = mount(<ProtocolPreviewCard {...props} />);
    expect(c.querySelector('[data-testid="preview-full-text"]')).toBeNull();
    expect(c.textContent).not.toContain("专属验收规则XYZ");
    const btn = [...c.querySelectorAll("button")].find((b) => b.textContent?.includes("查看完整协议草案全文"))!;
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    act(() => {
      btn.click();
    });
    expect(c.querySelector('[data-testid="preview-full-text"]')).not.toBeNull();
    expect(c.textContent).toContain("专属验收规则XYZ");
    const btn2 = [...c.querySelectorAll("button")].find((b) => b.textContent?.includes("收起完整草案全文"))!;
    act(() => {
      btn2.click();
    });
    expect(c.querySelector('[data-testid="preview-full-text"]')).toBeNull();
  });

  it("缺项时确认按钮禁用并提示还差什么", () => {
    const c = mount(<ProtocolPreviewCard {...props} missingLabels={["预算"]} />);
    const confirm = [...c.querySelectorAll("button")].find((b) => b.textContent?.includes("确认协议草案并发布匹配"))!;
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(c.textContent).toContain("还差：预算");
  });
});
