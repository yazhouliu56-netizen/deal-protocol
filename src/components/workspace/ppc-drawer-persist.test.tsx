// @vitest-environment jsdom
/**
 * UI 第 4 刀方案 A 考卷：previewVersion 递增导致草案卡整树重挂载时，
 * 已展开的高级抽屉与参考价依据保持开启不丢失（受控状态持有在 key 边界之上的父层）。
 * Harness 模拟 AiDemandCabin 的持有方式（状态在 keyed div 之外）。
 */
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PriceSuggestion } from "@/base/pricing/suggest-price";
import ProtocolPreviewCard from "./ProtocolPreviewCard";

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

const suggestion = { minYuan: 4000, maxYuan: 6000, recommendedYuan: 5000, floorYuan: 1000, basis: ["类目基准价"] } as unknown as PriceSuggestion;

const baseProps = {
  draft: { category: "装修维修", time: "下周六上午", area: "海淀区某小区", budgetYuan: 5000, note: "" },
  domainProfile: { scene: "装修维修", focusTags: [] },
  guidedFields: [],
  stages: [{ title: "完工交付", weightPct: 100, acceptance: "整体完工确认" }],
  liveProtocolPreview: null,
  photoFacts: [] as string[],
  missingLabels: [] as string[],
  publishing: false,
  onStagesChange: vi.fn(),
  onConfirm: vi.fn(),
};

/** 方案 B 后 Cabin 的真实结构：key 只挂泛光覆盖层，交互树不重挂载。 */
function Harness() {
  const [ver, setVer] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [basisOpen, setBasisOpen] = useState(false);
  return (
    <div>
      <button type="button" data-testid="bump-version" onClick={() => setVer((v) => v + 1)}>bump</button>
      <div className="relative min-w-0"><div key={ver} aria-hidden="true" className="duo-grow pointer-events-none absolute inset-0 z-10 rounded-3xl" />
        <ProtocolPreviewCard {...baseProps} priceSuggestion={suggestion} ppcAdvancedOpen={drawerOpen} onPpcAdvancedOpenChange={setDrawerOpen} priceBasisOpen={basisOpen} onPriceBasisOpenChange={setBasisOpen} />
      </div>
    </div>
  );
}

/** 旧结构（整卡 key 重挂载）保留作生存性回归：受控状态在极端重挂载下仍不丢失。 */
function HarnessKeyed() {
  const [ver, setVer] = useState(0);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [basisOpen, setBasisOpen] = useState(false);
  return (
    <div>
      <button type="button" data-testid="bump-version" onClick={() => setVer((v) => v + 1)}>bump</button>
      <div key={ver}>
        <ProtocolPreviewCard {...baseProps} priceSuggestion={suggestion} ppcAdvancedOpen={drawerOpen} onPpcAdvancedOpenChange={setDrawerOpen} priceBasisOpen={basisOpen} onPriceBasisOpenChange={setBasisOpen} />
      </div>
    </div>
  );
}

describe("方案 A：抽屉状态跨重挂载保持", () => {
  it("展开抽屉+依据后 bump previewVersion 重挂载仍保持开启", () => {
    const c = mount(<HarnessKeyed />);
    const toggle = () => c.querySelector('[data-testid="ppc-advanced-toggle"]') as HTMLButtonElement | null;
    expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
    expect(c.querySelector('[data-testid="ppc-advanced-drawer"]')).toBeNull();

    act(() => { toggle()?.click(); });
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(c.querySelector('[data-testid="ppc-advanced-drawer"]')).not.toBeNull();

    const basisBtn = c.querySelector("[data-testid='price-suggestion'] button") as HTMLButtonElement | null;
    expect(basisBtn).not.toBeNull();
    act(() => { basisBtn?.click(); });
    expect(c.querySelector('[data-testid="price-basis"]')?.textContent).toContain("建议价 ¥5000");

    // 模拟 AiDemandCabin 的 previewVersion 递增（key 变化整树重挂载）
    act(() => { (c.querySelector('[data-testid="bump-version"]') as HTMLButtonElement).click(); });
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(c.querySelector('[data-testid="ppc-advanced-drawer"]')).not.toBeNull();
    expect(c.querySelector('[data-testid="price-basis"]')?.textContent).toContain("建议价 ¥5000");
  });

  it("方案 B：previewVersion 递增不重挂载交互树（节点同一 + 焦点保持 + 泛光层独立重放）", () => {
    const c = mount(<Harness />);
    const toggle = () => c.querySelector('[data-testid="ppc-advanced-toggle"]') as HTMLButtonElement | null;
    act(() => { toggle()?.click(); });
    const basisBtn = c.querySelector("[data-testid='price-suggestion'] button") as HTMLButtonElement | null;
    act(() => { basisBtn?.click(); });
    const cardBefore = c.querySelector('[data-testid="protocol-preview"]');
    const glowBefore = c.querySelector('[aria-hidden="true"].duo-grow');
    expect(cardBefore).not.toBeNull();
    expect(glowBefore).not.toBeNull();
    act(() => { toggle()?.focus(); });
    expect(document.activeElement).toBe(toggle());

    act(() => { (c.querySelector('[data-testid="bump-version"]') as HTMLButtonElement).click(); });
    // 交互树节点未被销毁分离（同一 DOM 节点），焦点不丢失
    expect(c.querySelector('[data-testid="protocol-preview"]')).toBe(cardBefore);
    expect(document.activeElement).toBe(toggle());
    // 泛光覆盖层随版本变更重挂载重放动效（新节点），抽屉/依据保持开启
    expect(c.querySelector('[aria-hidden="true"].duo-grow')).not.toBe(glowBefore);
    expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
    expect(c.querySelector('[data-testid="price-basis"]')?.textContent).toContain("建议价 ¥5000");
  });

  it("接单模式仅高级抽屉一份（主卡副本已切除，防 testid 重复回归）", () => {
    const c = mount(<ProtocolPreviewCard {...baseProps} priceSuggestion={suggestion} onQuoteModeChange={vi.fn()} quoteMode="A1" />);
    const t = c.querySelector('[data-testid="ppc-advanced-toggle"]') as HTMLButtonElement | null;
    act(() => { t?.click(); });
    const all = c.querySelectorAll('[data-testid="quote-mode-b"]');
    expect(all.length).toBe(1);
    expect(c.querySelector('[data-testid="ppc-advanced-drawer"]')?.contains(all[0])).toBe(true);
    expect(c.querySelectorAll('[data-testid="quote-mode-control"]').length).toBe(1);
  });

  it("搭子场景不渲染接单模式（抽屉副本门控）", () => {
    const c = mount(<ProtocolPreviewCard {...baseProps} priceSuggestion={suggestion} sceneKind="buddy" onQuoteModeChange={vi.fn()} quoteMode="A1" />);
    const t = c.querySelector('[data-testid="ppc-advanced-toggle"]') as HTMLButtonElement | null;
    act(() => { t?.click(); });
    expect(c.querySelectorAll('[data-testid="quote-mode-b"]').length).toBe(0);
    expect(c.querySelectorAll('[data-testid="quote-mode-control"]').length).toBe(0);
  });

  it("未传受控 props 时退回卡内本地状态（独立挂载兼容）", () => {
    const c = mount(<ProtocolPreviewCard {...baseProps} priceSuggestion={suggestion} />);
    const t = c.querySelector('[data-testid="ppc-advanced-toggle"]') as HTMLButtonElement | null;
    act(() => { t?.click(); });
    expect(t?.getAttribute("aria-expanded")).toBe("true");
    expect(c.querySelector('[data-testid="ppc-advanced-drawer"]')).not.toBeNull();
  });

  it("根治第3刀：空预算三档直出主卡且抽屉隐藏，填预算后回到抽屉（testid 恒一份）", () => {
    const withTiers = {
      ...suggestion,
      experientialTiers: { comfort: 4500, premium: 5000, bespoke: 6000 },
    } as unknown as PriceSuggestion;
    const emptyBudget = { ...baseProps, draft: { ...baseProps.draft, budgetYuan: 0 } };
    const c = mount(<ProtocolPreviewCard {...emptyBudget} priceSuggestion={withTiers} />);
    expect(c.querySelector('[data-testid="card-price-hint"]')?.textContent).toContain("AI 参考价");
    expect(c.querySelectorAll('[data-testid="experiential-tiers"]').length).toBe(1);
    expect(c.querySelector('[data-testid="tier-资深口碑档"]')).not.toBeNull();
    const t = c.querySelector('[data-testid="ppc-advanced-toggle"]') as HTMLButtonElement | null;
    act(() => { t?.click(); });
    // 抽屉展开时该组仍只在主卡一份，抽屉内 price-suggestion 同步隐藏
    expect(c.querySelectorAll('[data-testid="experiential-tiers"]').length).toBe(1);
    expect(c.querySelector('[data-testid="price-suggestion"]')).toBeNull();

    const c2 = mount(<ProtocolPreviewCard {...baseProps} priceSuggestion={withTiers} />);
    expect(c2.querySelector('[data-testid="card-price-hint"]')).toBeNull();
    const t2 = c2.querySelector('[data-testid="ppc-advanced-toggle"]') as HTMLButtonElement | null;
    act(() => { t2?.click(); });
    expect(c2.querySelector('[data-testid="price-suggestion"]')).not.toBeNull();
    expect(c2.querySelectorAll('[data-testid="experiential-tiers"]').length).toBe(1);
    expect(c2.querySelector('[data-testid="ppc-advanced-drawer"]')?.contains(c2.querySelector('[data-testid="experiential-tiers"]'))).toBe(true);
  });

  it("根治第3刀：编辑铅笔独立 shrink-0 包裹（长文本不孤立换行）", () => {
    const emptyBudget = { ...baseProps, draft: { ...baseProps.draft, budgetYuan: 0 } };
    const c = mount(<ProtocolPreviewCard {...emptyBudget} priceSuggestion={suggestion} onDraftChange={vi.fn()} onGuidedChange={vi.fn()} />);
    const icons = [...c.querySelectorAll('[data-testid="edit-pencil-icon"]')];
    expect(icons.length).toBeGreaterThanOrEqual(2);
    for (const icon of icons) {
      expect(icon.className).toContain("shrink-0");
      expect(icon.parentElement?.className).toContain("inline-flex");
    }
  });
});
