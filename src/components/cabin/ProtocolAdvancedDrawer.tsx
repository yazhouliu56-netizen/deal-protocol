"use client";

/**
 * UI 第 2 刀抽离：草案卡低频高级能力抽屉——「价格明细与更多约定（可按需调整）」，默认折叠。
 * 收纳：交付要求条目编辑 / 参考价依据与底线、三档体验价 / 分期百分比编辑器 / 接单模式三选 /
 * 违约说明条目编辑 / 完整全文。状态仍由 ProtocolPreviewCard 持有（stages/preview/budget 回调透传），
 * 抽屉开合与参考价依据（showBasis）经受控 props 由 AiDemandCabin 持有（方案 A，缺省退回内态）；data-testid 与文案锚点逐字保留。
 * 场景门控：搭子场景隐藏分期编辑与接单模式（严肃商业分期不露面）。
 */
import { useState } from "react";
import { Sparkles, TrendingUp } from "lucide-react";
import { appendGuidedCustomValue, splitGuidedMultiValue, toggleGuidedMultiValue, type GuidedField, type LiveProtocolPreview, type SuggestedStage } from "@/base/order/publish-draft";
import type { BudgetGap, PriceSuggestion } from "@/base/pricing/suggest-price";
import type { SceneKind } from "./SceneCategoryCards";

export interface ProtocolAdvancedDrawerProps {
  sceneKind: SceneKind;
  /** 递增信号：>0 时抽屉展开（分期开关开启、低预算预警等明确的用户动作触发）。 */
  autoOpenSignal?: number;
  liveProtocolPreview: LiveProtocolPreview | null;
  onPreviewChange?: (next: LiveProtocolPreview) => void;
  priceSuggestion?: PriceSuggestion | null;
  /** 空预算时参考价/三档已直出主卡，抽屉同步隐藏该组（互斥，保证 testid 唯一）。 */
  hidePriceBlock?: boolean;
  budgetGap?: BudgetGap | null;
  budgetYuan: number;
  onBudgetChange: (v: number) => void;
  allowProviderQuote?: boolean;
  onToggleAllowProviderQuote?: (v: boolean) => void;
  showProfessionalQuoteModes?: boolean;
  staged: boolean;
  stages: SuggestedStage[];
  stageSum: number;
  stagesValid: boolean;
  onStagesChange: (s: SuggestedStage[]) => void;
  /** 截图体验刀：分期验收付款开关已收进抽屉（搭子隐藏），缺省不渲染。 */
  onToggleStaged?: (v: boolean) => void;
  aiRecommendedStaged?: boolean;
  quoteMode?: "A1" | "A2" | "B";
  onQuoteModeChange?: (m: "A1" | "A2" | "B") => void;
  /** UI 第 4 刀方案 A：开合受控（由 AiDemandCabin 在 previewVersion key 边界之上持有，防重挂载丢失）；缺省退回组件内态。 */
  open?: boolean;
  onOpenChange?: (v: boolean) => void;
  /** 参考价依据展开受控（同上口径，缺省退回内态）。 */
  showBasis?: boolean;
  onShowBasisChange?: (v: boolean) => void;
  /** 第2A刀：引导字段透传——multiple 槽位（如居家禁忌）在此支持预设多选+自定义叠加，缺省不渲染。 */
  guidedFields?: GuidedField[];
  onGuidedChange?: (key: string, value: string) => void;
}

function AdvTitle({ children }: { children: string }) {
  return <h4 className="text-sm font-bold text-[var(--color-duo-eel)]">{children}</h4>;
}

export default function ProtocolAdvancedDrawer(props: ProtocolAdvancedDrawerProps) {
  const { sceneKind, liveProtocolPreview, onPreviewChange, priceSuggestion, hidePriceBlock, budgetGap, budgetYuan, onBudgetChange, allowProviderQuote, onToggleAllowProviderQuote, showProfessionalQuoteModes, staged, stages, stageSum, stagesValid, onStagesChange, onToggleStaged, aiRecommendedStaged, quoteMode = "A1", onQuoteModeChange, open: openProp, onOpenChange, showBasis: showBasisProp, onShowBasisChange, guidedFields, onGuidedChange } = props;
  // 受控优先、内态兜底：信号展开由 PPC 在 effect 内回调 onOpenChange（不在子组件渲染期回写父级）
  const [internalOpen, setInternalOpen] = useState(false);
  const [internalShowBasis, setInternalShowBasis] = useState(false);
  const open = openProp ?? internalOpen;
  const showBasis = showBasisProp ?? internalShowBasis;
  const setOpen = (u: boolean | ((p: boolean) => boolean)) => { const next = typeof u === "function" ? u(open) : u; setInternalOpen(next); onOpenChange?.(next); };
  const setShowBasis = (u: boolean | ((p: boolean) => boolean)) => { const next = typeof u === "function" ? u(showBasis) : u; setInternalShowBasis(next); onShowBasisChange?.(next); };
  const [showFull, setShowFull] = useState(false);
  const [multiCustom, setMultiCustom] = useState("");

  const setStage = (idx: number, patch: Partial<SuggestedStage>) =>
    onStagesChange(stages.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  const setWeight = (idx: number, v: number) => setStage(idx, { weightPct: v });
  const removeStage = (idx: number) => onStagesChange(stages.filter((_, i) => i !== idx));
  const addStage = () =>
    onStagesChange([...stages, { title: `新阶段${stages.length + 1}`, weightPct: 0, acceptance: "验收确认" }]);
  const amountOf = (pct: number) =>
    budgetYuan > 0 ? `¥${Math.round((budgetYuan * pct) / 100)}` : "¥—";

  const editPreviewList = (field: "responsibilities" | "breachNotes", idx: number, v: string) => {
    if (!liveProtocolPreview || !onPreviewChange) return;
    onPreviewChange({
      ...liveProtocolPreview,
      [field]: liveProtocolPreview[field].map((x, i) => (i === idx ? v : x)),
    });
  };
  const removePreviewItem = (field: "responsibilities" | "breachNotes", idx: number) => {
    if (!liveProtocolPreview || !onPreviewChange) return;
    onPreviewChange({
      ...liveProtocolPreview,
      [field]: liveProtocolPreview[field].filter((_, i) => i !== idx),
    });
  };
  const addPreviewItem = (field: "responsibilities" | "breachNotes") => {
    if (!liveProtocolPreview || !onPreviewChange) return;
    onPreviewChange({ ...liveProtocolPreview, [field]: [...liveProtocolPreview[field], ""] });
  };

  const isBuddy = sceneKind === "buddy";
  return (
    <div className="mt-3">
      <button
        type="button"
        data-testid="ppc-advanced-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-[44px] w-full scroll-mt-24 items-center justify-between rounded-full border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-bold text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
      >
        <span>价格明细与更多约定（可按需调整）</span>
        <span aria-hidden="true">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div className="duo-rise mt-3 space-y-4 rounded-3xl border border-[var(--color-duo-swan)] bg-white p-3" data-testid="ppc-advanced-drawer">
          {onPreviewChange && liveProtocolPreview && (
            <section>
              <AdvTitle>交付要求明细</AdvTitle>
              {liveProtocolPreview.responsibilities.length > 0 && (
                <ul className="mt-1 space-y-1.5 text-sm leading-6 text-[var(--color-duo-wolf)]">
                  {liveProtocolPreview.responsibilities.map((r, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <span aria-hidden className="pt-2 text-[var(--color-duo-green-ink)]">✓</span>
                      <textarea
                        rows={2}
                        aria-label={`交付要求${i + 1}`}
                        value={r}
                        onChange={(e) => editPreviewList("responsibilities", i, e.target.value)}
                        className="min-h-[44px] min-w-0 flex-1 resize-y whitespace-normal break-words rounded-2xl border border-transparent bg-transparent px-2 py-1.5 text-base leading-6 text-[var(--color-duo-eel)] focus:border-[var(--color-duo-blue)] focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label={`删除交付要求${i + 1}`}
                        onClick={() => removePreviewItem("responsibilities", i)}
                        className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full text-[var(--color-duo-hare)] hover:bg-[var(--color-duo-polar)]"
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                onClick={() => addPreviewItem("responsibilities")}
                className="mt-1 inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-medium text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
              >
                ＋ 加一条交付要求
              </button>
            </section>
          )}

          {(guidedFields ?? []).filter((f) => f.multiple).map((f) => (
            <section key={f.key} data-testid="drawer-multi-guided">
              <AdvTitle>{`${f.question}（可多选）`}</AdvTitle>
              <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label={f.question}>
                {f.options.map((o) => {
                  const on = splitGuidedMultiValue(f.value).includes(o);
                  return (
                    <button
                      key={o}
                      type="button"
                      aria-pressed={on}
                      onClick={() => onGuidedChange?.(f.key, toggleGuidedMultiValue(f.value, o))}
                      className={`inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-3.5 py-1.5 text-sm text-[var(--color-duo-blue-ink)] shadow-sm ${on ? "bg-[var(--color-duo-blue-mist)] font-bold" : ""}`}
                    >
                      {o}
                    </button>
                  );
                })}
              </div>
              <div className="mt-2 flex items-center gap-1.5">
                <input
                  aria-label="自定义居家禁忌"
                  value={multiCustom}
                  onChange={(e) => setMultiCustom(e.target.value)}
                  placeholder="补充自定义禁忌"
                  className="min-h-[44px] min-w-0 flex-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
                />
                <button
                  type="button"
                  disabled={!multiCustom.trim()}
                  onClick={() => { onGuidedChange?.(f.key, appendGuidedCustomValue(f.value, multiCustom)); setMultiCustom(""); }}
                  className="inline-flex min-h-[44px] shrink-0 items-center rounded-full bg-[var(--color-duo-green)] px-3.5 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-40"
                >
                  加入自定义
                </button>
              </div>
            </section>
          ))}

          {priceSuggestion && !hidePriceBlock && (
            <section>
              <AdvTitle>参考价明细</AdvTitle>
              <div className="mt-2" data-testid="price-suggestion">
                <button
                  type="button"
                  onClick={() => setShowBasis((v) => !v)}
                  aria-expanded={showBasis}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-full bg-[var(--color-duo-blue-mist)] px-3 text-xs font-medium text-[var(--color-duo-blue-ink)]"
                >
                  <Sparkles className="mr-1 inline size-4" aria-hidden="true" />AI 参考价：¥{priceSuggestion.minYuan} ~ ¥{priceSuggestion.maxYuan}
                  <span aria-hidden>{showBasis ? "▴" : "▾"}</span>
                </button>
                {priceSuggestion.tierLabel && (
                  <span className="ml-2 inline-flex min-h-[28px] items-center rounded-full bg-[var(--color-duo-blue-mist)] px-2.5 text-xs font-bold text-[var(--color-duo-blue-ink)]" data-testid="drawer-tier-label">{priceSuggestion.tierLabel}</span>
                )}
                {showBasis && (
                  <ul className="duo-rise mt-1.5 space-y-0.5 rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-wolf)]" data-testid="price-basis">
                    {priceSuggestion.basis.map((b, i) => (
                      <li key={i}>· {b}</li>
                    ))}
                    <li>建议价 ¥{priceSuggestion.recommendedYuan}（平台底线 ¥{priceSuggestion.floorYuan}）</li>
                  </ul>
                )}
                {budgetGap?.kind === "belowRange" && (
                  <div className="mt-2 rounded-2xl bg-amber-50 px-3 py-2.5 text-xs leading-5 text-amber-800" role="status">
                    <p>
                      当前预算 ¥{budgetYuan} 低于同类需求常见参考价（¥{priceSuggestion.minYuan}–¥{priceSuggestion.maxYuan}），接单率可能较低。
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => onBudgetChange(priceSuggestion.recommendedYuan)}
                        className="inline-flex min-h-[44px] items-center rounded-full bg-amber-600 px-3 text-xs font-bold text-white"
                      >
                        一键调整为参考价 ¥{priceSuggestion.recommendedYuan}
                      </button>
                      {showProfessionalQuoteModes !== false && onToggleAllowProviderQuote && (
                        <button
                          type="button"
                          aria-pressed={!!allowProviderQuote}
                          onClick={() => onToggleAllowProviderQuote(!allowProviderQuote)}
                          className="inline-flex min-h-[44px] items-center rounded-full border border-amber-500 bg-white px-3 text-xs font-medium text-amber-800"
                        >
                          {allowProviderQuote ? "已开启：允许服务方报价协商 ✓" : "开启“允许服务方报价协商”"}
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {budgetGap?.kind === "belowFloor" && (
                  <p className="mt-2 rounded-2xl bg-red-50 px-3 py-2 text-xs leading-5 text-red-700" role="alert">
                    预算低于平台最低保障价 ¥{priceSuggestion.floorYuan}，暂无法发布——请至少填到 ¥{priceSuggestion.floorYuan}。
                  </p>
                )}
                {budgetGap?.kind === "aboveRange" && (
                  <p className="mt-2 text-xs text-[var(--color-duo-wolf)]" role="status">
                    您的预算较充裕，建议在备注里注明更高交付标准或急迫程度，以匹配更资深的服务方。
                  </p>
                )}
                {/* 模块9 情绪/体验型三档参考价：点选即采用为预算（鼓励开启服务方报价看口碑选人） */}
                {priceSuggestion.experientialTiers && (
                  <div className="mt-2" data-testid="experiential-tiers">
                    <p className="text-xs font-bold text-[var(--color-duo-eel)]">按期望选一档体验预算：</p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {(
                        [
                          ["标准舒适档", priceSuggestion.experientialTiers.comfort],
                          ["资深口碑档", priceSuggestion.experientialTiers.premium],
                          ["专属定制档", priceSuggestion.experientialTiers.bespoke],
                        ] as Array<[string, number]>
                      ).map(([label, amount]) => (
                        <button
                          key={label}
                          type="button"
                          data-testid={`tier-${label}`}
                          onClick={() => onBudgetChange(amount)}
                          className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-3 text-xs font-bold text-[var(--color-duo-blue-ink)] shadow-sm"
                        >
                          {label} ¥{amount}
                        </button>
                      ))}
                    </div>
                    {showProfessionalQuoteModes !== false && onToggleAllowProviderQuote && !allowProviderQuote && (
                      <button
                        type="button"
                        onClick={() => onToggleAllowProviderQuote(true)}
                        className="mt-1.5 inline-flex min-h-[36px] items-center rounded-full bg-[var(--color-duo-blue-mist)] px-3 text-xs font-bold text-[var(--color-duo-blue-ink)]"
                      >
                        开启允许服务方报价，凭口碑选人
                      </button>
                    )}
                  </div>
                )}
                {priceSuggestion.marketNote && (
                  <p className="mt-1.5 text-[11px] font-bold text-[var(--color-duo-blue-ink)]" data-testid="market-note">
                    <TrendingUp className="mr-1 inline size-4" aria-hidden="true" />{priceSuggestion.marketNote}
                  </p>
                )}
              </div>
            </section>
          )}

          {!isBuddy && onToggleStaged && (
            <button
              type="button"
              role="switch"
              aria-checked={staged}
              aria-label="分期验收付款"
              onClick={() => onToggleStaged(!staged)}
              className="flex min-h-[44px] w-full scroll-mt-24 items-center justify-between rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 text-sm text-[var(--color-duo-eel)] shadow-sm"
              data-testid="staged-toggle"
            >
              <span>
                分期验收付款
                {aiRecommendedStaged && (
                  <span className="ml-2 rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[11px] font-medium text-[var(--color-duo-blue-ink)]">
                    AI 建议分期
                  </span>
                )}
              </span>
              <span className={`font-bold ${staged ? "text-[var(--color-duo-green-ink)]" : "text-[var(--color-duo-hare)]"}`}>
                {staged ? "已开启 ●" : "已关闭 ○"}
              </span>
            </button>
          )}
          {!isBuddy && staged && stages.length > 0 && (
            <section>
              <AdvTitle>分期明细</AdvTitle>
              <div className="mt-2 space-y-2">
                {stages.map((s, i) => (
                  <div key={i} className="rounded-2xl border border-[var(--color-duo-polar)] p-2" data-testid="stage-row">
                    {/* 8C：标题独立首行完整显示，不再与金额/占比挤压截断 */}
                    <input
                      aria-label={`阶段${i + 1}名称`}
                      value={s.title}
                      onChange={(e) => setStage(i, { title: e.target.value })}
                      className="min-h-[44px] w-full rounded-2xl border border-transparent bg-transparent px-2 py-1.5 text-base font-medium text-[var(--color-duo-eel)] focus:border-[var(--color-duo-blue)] focus:outline-none"
                    />
                    <div className="flex items-center gap-2 text-sm">
                      <span className="shrink-0 text-xs font-medium text-[var(--color-duo-wolf)]">{amountOf(Number(s.weightPct) || 0)}</span>
                      <div className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-[var(--color-duo-polar)]">
                        <div
                          className="h-full rounded-full bg-[var(--color-duo-green)] transition-all"
                          style={{ width: `${Math.min(100, Math.max(0, Number(s.weightPct) || 0))}%` }}
                        />
                      </div>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        aria-label={`${s.title}权重`}
                        className="w-14 shrink-0 rounded-lg border border-[var(--color-duo-swan)] px-2 py-1 text-base sm:w-16"
                        value={s.weightPct}
                        onChange={(e) => setWeight(i, Number(e.target.value))}
                      />
                      <span className="shrink-0 text-xs text-[var(--color-duo-hare)]">%</span>
                      {stages.length > 1 && (
                        <button
                          type="button"
                          aria-label={`删除阶段${s.title}`}
                          onClick={() => removeStage(i)}
                          className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full text-[var(--color-duo-hare)] hover:bg-[var(--color-duo-polar)]"
                        >
                          ×
                        </button>
                      )}
                    </div>
                    <input
                      aria-label={`阶段${i + 1}验收凭证`}
                      value={s.acceptance}
                      onChange={(e) => setStage(i, { acceptance: e.target.value })}
                      placeholder="验收凭证，如：完工对比照片"
                      className="mt-1 min-h-[44px] w-full rounded-2xl border border-transparent bg-transparent px-2 py-1.5 text-sm text-[var(--color-duo-wolf)] focus:border-[var(--color-duo-blue)] focus:outline-none"
                    />
                  </div>
                ))}
                {stages.length < 5 && (
                  <button
                    type="button"
                    onClick={addStage}
                    className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-medium text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
                  >
                    ＋ 加一期
                  </button>
                )}
                <p className={`text-xs ${stagesValid ? "text-[var(--color-duo-green-ink)]" : "text-red-600"}`}>
                  分期合计 {stageSum}%{stagesValid ? "" : "（须调整为 100% 才能发布）"}
                </p>
              </div>
            </section>
          )}
          {!isBuddy && !staged && stages.length === 0 && (
            <button
              type="button"
              onClick={addStage}
              className="mt-2 inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-medium text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
            >
              ＋ 加一期（100%）
            </button>
          )}
          {!isBuddy && staged && stages.length === 0 && (
            <p className="mt-1 text-sm text-[var(--color-duo-hare)]">分期建议随对话生成中，也可点下方「加一期」自建。</p>
          )}

          {showProfessionalQuoteModes !== false && onQuoteModeChange && !isBuddy && (
            <section>
              <div data-testid="quote-mode-control">
                <p className="text-xs font-bold text-[var(--color-duo-eel)]">
                  接单模式
                  {(staged || budgetGap?.kind === "belowRange") && (
                    <span className="ml-2 rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[11px] font-bold text-[var(--color-duo-blue-ink)]">
                      AI 建议：多人报价优选
                    </span>
                  )}
                </p>
                <div className="mt-1.5 flex flex-wrap gap-1.5" role="radiogroup" aria-label="接单模式">
                  {(
                    [
                      { key: "A1", label: "快接直签", desc: "首位合规师傅一键接单" },
                      { key: "A2", label: "单接可带报价", desc: "师傅可报价后您确认" },
                      { key: "B", label: "多人报价比选", desc: "多份报价择优选定" },
                    ] as const
                  ).map((o) => (
                    <button
                      key={o.key}
                      type="button"
                      role="radio"
                      aria-checked={quoteMode === o.key}
                      data-testid={`quote-mode-${o.key.toLowerCase()}`}
                      onClick={() => onQuoteModeChange(o.key)}
                      className={`min-h-[44px] scroll-mt-24 rounded-2xl border px-3 py-1.5 text-left shadow-sm ${
                        quoteMode === o.key
                          ? "border-[var(--color-duo-green)] bg-[var(--color-duo-green)]/10"
                          : "border-[var(--color-duo-swan)] bg-white hover:border-[var(--color-duo-blue)]"
                      }`}
                    >
                      <span className="block text-xs font-bold text-[var(--color-duo-eel)]">{o.label}</span>
                      <span className="block text-[11px] text-[var(--color-duo-wolf)]">{o.desc}</span>
                    </button>
                  ))}
                </div>
              </div>
            </section>
          )}

          {onPreviewChange && liveProtocolPreview && (
            <section>
              <AdvTitle>违约说明明细</AdvTitle>
              {liveProtocolPreview.breachNotes.length > 0 && (
                <ul className="mt-1 space-y-1.5 text-sm leading-6 text-[var(--color-duo-wolf)]">
                  {liveProtocolPreview.breachNotes.map((b, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <span aria-hidden className="pt-2">•</span>
                      <textarea
                        rows={2}
                        aria-label={`违约说明${i + 1}`}
                        value={b}
                        onChange={(e) => editPreviewList("breachNotes", i, e.target.value)}
                        className="min-h-[44px] min-w-0 flex-1 resize-y whitespace-normal break-words rounded-2xl border border-transparent bg-transparent px-2 py-1.5 text-base leading-6 text-[var(--color-duo-eel)] focus:border-[var(--color-duo-blue)] focus:outline-none"
                      />
                      <button
                        type="button"
                        aria-label={`删除违约说明${i + 1}`}
                        onClick={() => removePreviewItem("breachNotes", i)}
                        className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full text-[var(--color-duo-hare)] hover:bg-[var(--color-duo-polar)]"
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <button
                type="button"
                onClick={() => addPreviewItem("breachNotes")}
                className="mt-1 inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-medium text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
              >
                ＋ 加一条违约说明
              </button>
            </section>
          )}

          {/* 20% 折叠全文：默认收起，点开看完整草案条文 */}
          <div>
            <button
              type="button"
              onClick={() => setShowFull((v) => !v)}
              aria-expanded={showFull}
              className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-4 py-1.5 text-sm text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
            >
              {showFull ? "收起完整草案全文 ▴" : "查看完整协议草案全文 ▾"}
            </button>
            {showFull && liveProtocolPreview && (
              <div className="duo-rise mt-2 space-y-2 rounded-3xl bg-[var(--color-duo-polar)] p-4 text-sm leading-6 text-[var(--color-duo-wolf)]" data-testid="preview-full-text">
                <p className="font-bold text-[var(--color-duo-eel)]">{liveProtocolPreview.title}</p>
                {liveProtocolPreview.responsibilities.length > 0 && (
                  <div>
                    <p className="font-medium text-[var(--color-duo-eel)]">权责要点</p>
                    <ul className="list-disc pl-5">
                      {liveProtocolPreview.responsibilities.map((r) => <li key={r}>{r}</li>)}
                    </ul>
                  </div>
                )}
                {liveProtocolPreview.acceptanceRules.length > 0 && (
                  <div>
                    <p className="font-medium text-[var(--color-duo-eel)]">验收规则</p>
                    <ul className="list-disc pl-5">
                      {liveProtocolPreview.acceptanceRules.map((r) => <li key={r}>{r}</li>)}
                    </ul>
                  </div>
                )}
                {liveProtocolPreview.breachNotes.length > 0 && (
                  <div>
                    <p className="font-medium text-[var(--color-duo-eel)]">违约保障</p>
                    <ul className="list-disc pl-5">
                      {liveProtocolPreview.breachNotes.map((b) => <li key={b}>{b}</li>)}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
