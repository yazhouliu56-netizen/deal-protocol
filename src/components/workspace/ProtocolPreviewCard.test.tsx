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
/** UI 第 2 刀：高级明细默认折叠，考卷模拟用户先展开「价格明细与更多约定」再操作。 */
function expandAdvanced(c: HTMLElement) {
  const t = c.querySelector('[data-testid="ppc-advanced-toggle"]') as HTMLButtonElement | null;
  if (t && t.getAttribute("aria-expanded") !== "true") {
    act(() => { t.click(); });
  }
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
    expandAdvanced(c);
    const t = c.textContent ?? "";
    expect(t).toContain("交付清单与核心要求");
    expect(t).toContain("时间与地点约定");
    expect(t).toContain("金额与分期验收");
    expect(t).toContain("行业保障与违约赔付");
    expect(t).toContain("包工包料确认");
    expect(t).toContain("¥2,500".replace(",", "")); // ¥2500 确定性折算
    expect(t).toContain("墙面霉斑明显");
    expect(t).toContain("完工现场对比照片");
    expect(t).toContain("全款由平台保障");
  });

  it("全文默认折叠，点开才见专属验收规则，再点收起", () => {
    const c = mount(<ProtocolPreviewCard {...props} />);
    expect(c.querySelector('[data-testid="preview-full-text"]')).toBeNull();
    expect(c.textContent).not.toContain("专属验收规则XYZ");
    expandAdvanced(c);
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

  it("11 批隐私红线：上门按摩隐藏对比照片开关，改时间打卡核销", () => {
    const c = mount(
      <ProtocolPreviewCard
        {...props}
        draft={{ category: "上门按摩", time: "今晚8点", area: "小区", budgetYuan: 160, note: "" }}
        domainProfile={{ scene: "上门按摩", focusTags: ["隐私合规"] }}
        onToggleComparisonPhoto={vi.fn()}
      />,
    );
    const t = c.textContent ?? "";
    expect(t).toContain("隐私服务不拍对比照片");
    const photoSwitch = [...c.querySelectorAll("button")].find((b) => b.textContent?.includes("完工对比照片"));
    expect(photoSwitch).toBeUndefined();
  });

  it("11 批条款全文不截断：交付要求/违约说明渲染为多行文本域", () => {
    const c = mount(
      <ProtocolPreviewCard
        {...props}
        onPreviewChange={vi.fn()}
        liveProtocolPreview={{
          title: "草案",
          responsibilities: ["一条很长的交付要求：完工后须将全屋玻璃擦拭干净并拖地两遍，垃圾袋装下楼"],
          acceptanceRules: [],
          breachNotes: ["一条很长的违约说明：迟到超过三十分钟按约定比例赔付并计入信用记录"],
        }}
      />,
    );
    // 默认折叠：未展开时编辑器不在 DOM；展开后可编辑且值不截断
    expect(c.querySelector('textarea[aria-label="交付要求1"]')).toBeNull();
    expandAdvanced(c);
    const resp = c.querySelector('textarea[aria-label="交付要求1"]') as HTMLTextAreaElement | null;
    const breach = c.querySelector('textarea[aria-label="违约说明1"]') as HTMLTextAreaElement | null;
    expect(resp?.value).toContain("垃圾袋装下楼");
    expect(breach?.value).toContain("计入信用记录");
  });

  it("12 批三级合规：🔴违法交付要求红色横幅拦截并禁用发布", () => {
    const c = mount(
      <ProtocolPreviewCard
        {...props}
        liveProtocolPreview={{
          title: "草案",
          responsibilities: ["提供上门性服务陪睡"],
          acceptanceRules: [],
          breachNotes: [],
        }}
      />,
    );
    expect(c.querySelector('[data-testid="compliance-warning"]')?.textContent).toContain("平台合规");
    const confirm = [...c.querySelectorAll("button")].find((b) => b.textContent?.includes("确认协议草案并发布匹配"))!;
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
  });

  it("12 批三级合规：🟠私密场景着装偏好只给琥珀提醒、不禁用发布", () => {
    const c = mount(
      <ProtocolPreviewCard
        {...props}
        draft={{ category: "上门按摩", time: "今晚8点", area: "小区", budgetYuan: 160, note: "" }}
        domainProfile={{ scene: "上门按摩", focusTags: ["隐私合规"] }}
        liveProtocolPreview={{
          title: "草案",
          responsibilities: ["要求穿特殊丝袜服务"],
          acceptanceRules: [],
          breachNotes: [],
        }}
      />,
    );
    expect(c.querySelector('[data-testid="compliance-notice"]')?.textContent).toContain("公序良俗");
    expect(c.querySelector('[data-testid="compliance-warning"]')).toBeNull();
    const confirm = [...c.querySelectorAll("button")].find((b) => b.textContent?.includes("确认协议草案并发布匹配"))!;
    expect((confirm as HTMLButtonElement).disabled).toBe(false);
  });

  it("第2A刀：家庭共享禁忌脱敏提示条渲染；缺省回落 home_rules 引导值", () => {
    const c = mount(<ProtocolPreviewCard {...props} householdTaboos={["忌油漆味", "怕猫毛"]} />);
    expandAdvanced(c);
    const el = c.querySelector('[data-testid="preview-household-taboos"]');
    expect(el?.textContent).toContain("家庭共享禁忌与居家约定");
    expect(el?.textContent).toContain("忌油漆味；怕猫毛");
    const c2 = mount(
      <ProtocolPreviewCard
        {...props}
        guidedFields={[{ key: "home_rules", question: "居家禁忌", options: [], required: false, value: "优先同性别服务者；家中有宠物", widget: "chips" as const, multiple: true }]}
      />,
    );
    expect(c2.querySelector('[data-testid="preview-household-taboos"]')?.textContent).toContain("优先同性别服务者");
  });

  it("缺项时确认按钮禁用并提示还差什么", () => {
    const c = mount(<ProtocolPreviewCard {...props} missingLabels={["预算"]} />);
    const confirm = [...c.querySelectorAll("button")].find((b) => b.textContent?.includes("确认协议草案并发布匹配"))!;
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(c.textContent).toContain("还差：预算");
  });

  it("截图刀：分期已开启时自动展开抽屉提示，分期编辑器可达", () => {
    const c = mount(<ProtocolPreviewCard {...props} onToggleStaged={vi.fn()} />);
    const toggle = c.querySelector('[data-testid="ppc-advanced-toggle"]') as HTMLButtonElement | null;
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(c.querySelector('[data-testid="stage-row"]')).not.toBeNull();
    expect(c.querySelector("input[aria-label='隐蔽验收权重']")).not.toBeNull();
  });

  it("截图刀：分期开关收进抽屉——主卡默认不外露，展开后可切", () => {
    const onToggleStaged = vi.fn();
    const c = mount(<ProtocolPreviewCard {...props} stagedEnabled={false} onToggleStaged={onToggleStaged} />);
    expect(c.querySelector('[data-testid="staged-toggle"]')).toBeNull();
    expect(c.textContent).not.toContain("分期验收付款");
    expandAdvanced(c);
    const sw = c.querySelector('[data-testid="staged-toggle"]') as HTMLButtonElement | null;
    expect(sw).not.toBeNull();
    expect(sw?.getAttribute("aria-checked")).toBe("false");
    expect(c.querySelector('[data-testid="ppc-advanced-drawer"]')?.contains(sw as Node)).toBe(true);
    act(() => { sw?.click(); });
    expect(onToggleStaged).toHaveBeenCalledWith(true);
  });

  it("截图刀：纯线上单期摘要走在线交付口径、不再含「到达现场」", () => {
    const online = mount(<ProtocolPreviewCard {...props} sceneKind="online" stagedEnabled={false} stages={[{ title: "完工交付", weightPct: 100, acceptance: "整体完工确认" }]} />);
    const s1 = online.querySelector('[data-testid="single-stage-summary"]')?.textContent ?? "";
    expect(s1).toContain("服务方在线交付成果并经您验收确认后，放款 100%，含 3 次免费修改权益");
    expect(s1).toContain("验收凭证：在线成果验收确认");
    expect(s1).not.toContain("到达现场");
    const home = mount(<ProtocolPreviewCard {...props} stagedEnabled={false} stages={[{ title: "完工交付", weightPct: 100, acceptance: "整体完工确认" }]} />);
    expect(home.querySelector('[data-testid="single-stage-summary"]')?.textContent).toContain("到达现场");
  });

  it("UI 第 2 刀：纯线上场景隐藏服务地点行与对比照开关", () => {
    const c = mount(
      <ProtocolPreviewCard
        {...props}
        sceneKind="online"
        onDraftChange={vi.fn()}
        onToggleComparisonPhoto={vi.fn()}
      />,
    );
    expect([...c.querySelectorAll("button")].some((b) => b.getAttribute("aria-label") === "修改服务地点")).toBe(false);
    expect([...c.querySelectorAll("button")].some((b) => b.textContent?.includes("完工对比照片"))).toBe(false);
    expect([...c.querySelectorAll("button")].some((b) => b.getAttribute("aria-label") === "修改期望时间")).toBe(true);
  });

  it("UI 第 2 刀：搭子场景隐藏分期开关与分期编辑器", () => {
    const c = mount(<ProtocolPreviewCard {...props} sceneKind="buddy" onToggleStaged={vi.fn()} />);
    expect(c.querySelector('[data-testid="staged-toggle"]')).toBeNull();
    expandAdvanced(c);
    expect(c.querySelector('[data-testid="stage-row"]')).toBeNull();
  });

  it("第3-2刀：预算未填时参考价旁展示四维档位小标签；无标签时不渲染", () => {
    const suggestion = {
      minYuan: 120, maxYuan: 330, recommendedYuan: 180, floorYuan: 60,
      basis: ["基础家政保洁 ¥180"],
      difficultyTier: "L2" as const, tierLabel: "L2 专注 · 标准套餐", billingStyle: "duration_package" as const,
    };
    const c = mount(
      <ProtocolPreviewCard
        {...props}
        draft={{ ...props.draft, budgetYuan: 0 }}
        priceSuggestion={suggestion}
      />,
    );
    expect(c.querySelector('[data-testid="price-tier-label"]')?.textContent).toContain("L2 专注 · 标准套餐");
    expect(c.querySelector('[data-testid="card-price-hint"]')?.textContent).toContain("AI 参考价");
    const c2 = mount(
      <ProtocolPreviewCard
        {...props}
        draft={{ ...props.draft, budgetYuan: 0 }}
        priceSuggestion={{ ...suggestion, tierLabel: undefined }}
      />,
    );
    expect(c2.querySelector('[data-testid="price-tier-label"]')).toBeNull();
  });
});
