"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type {
  DomainProfile,
  GuidedField,
  LiveProtocolPreview,
  SuggestedStage,
  TalkDraft,
} from "@/base/order/publish-draft";
import { classifyBudget, type PriceSuggestion } from "@/base/pricing/suggest-price";
import { Camera, Sparkles, TrendingUp } from "lucide-react";
import {
  checkTextsCompliance,
  COMPLIANCE_MESSAGE,
  SOFT_COMPLIANCE_MESSAGE,
  isPrivacySensitiveText,
} from "@/base/safe/content-compliance";

export interface FocusSignal {
  fieldLabel: string;
  n: number;
}

export interface MissingItem {
  key: string;
  label: string;
}

export interface ProtocolPreviewCardProps {
  draft: TalkDraft;
  domainProfile: DomainProfile | null;
  guidedFields: GuidedField[];
  stages: SuggestedStage[];
  liveProtocolPreview: LiveProtocolPreview | null;
  /** 6 批：拍照识物事实（interpret.photoFacts），合同验收将要求完工对比照片。 */
  photoFacts?: string[];
  /** 缺失的主字段中文标签（如 ["期望时间","预算"]），空 = 已完备。 */
  missingLabels: string[];
  /** 8A 统一缺项清单（主字段 + 必填引导），可点击定位补齐。 */
  missingItems?: MissingItem[];
  onLocateMissing?: (key: string) => void;
  publishing: boolean;
  onStagesChange: (stages: SuggestedStage[]) => void;
  onConfirm: () => void;
  /** 8A 手改第一公民：主字段内联编辑回调（无则只读回落，兼容旧挂载）。 */
  onDraftChange?: (patch: Partial<TalkDraft>) => void;
  onGuidedChange?: (key: string, value: string) => void;
  onPreviewChange?: (next: LiveProtocolPreview) => void;
  needsComparisonPhoto?: boolean;
  onToggleComparisonPhoto?: (v: boolean) => void;
  /** 9 批：分期验收开关（缺省由 stages 长度推导：>1 期视为开启）。 */
  stagedEnabled?: boolean;
  onToggleStaged?: (v: boolean) => void;
  /** AI 基于品类/复杂度推荐分期（开关旁徽章）。 */
  aiRecommendedStaged?: boolean;
  /** 10 批条件参考价（金额区联动展示与低预算守护）。 */
  priceSuggestion?: PriceSuggestion | null;
  allowProviderQuote?: boolean;
  onToggleAllowProviderQuote?: (v: boolean) => void;
  /** 模块2 接单模式：A1 快接直签 / A2 单接可带报价 / B 多人报价比选。 */
  quoteMode?: "A1" | "A2" | "B";
  onQuoteModeChange?: (m: "A1" | "A2" | "B") => void; /** 首月开关：false 时隐藏专业模式切牌与报价开关（缺省undefined兼容直挂载）。 */ showProfessionalQuoteModes?: boolean;
  /** 缺失芯片点击定位信号（卡片据此打开对应内联编辑并高亮 2 秒）。 */
  focusSignal?: FocusSignal | null;
  /** 批17A：纯线上单标志（发布确认上方隐私明示双文案；缺省按线下口径）。 */
  privacyOnlineOnly?: boolean;
  /** 批20：家庭归因/直签摘要行（发单面板状态同步展示，缺省不渲染）。 */
  batch20Summary?: string;
  /** 22A：地点操作区插槽（定位/地图/常用地址/纯线上，渲染于时间与地点约定区内，单一数据源）。 */
  locationSlot?: ReactNode;
  /** 22A：卡片底部高级约定抽屉插槽（低频选项统一收纳，缺省不渲染）。 */
  advancedSlot?: ReactNode;
}

const chipCls =
  "rounded-full bg-[var(--color-duo-blue-mist)] px-2.5 py-1 text-xs font-medium text-[var(--color-duo-blue-ink)]";

function FieldRow({ label, value, done }: { label: string; value: string; done: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1 text-sm">
      <span className="shrink-0 text-[var(--color-duo-wolf)]">{label}</span>
      <span className={`text-right ${done ? "font-medium text-[var(--color-duo-eel)]" : "text-[var(--color-duo-hare)]"}`}>
        {done ? value : "待补充"}
      </span>
    </div>
  );
}

/** 8A 内联可编辑行：值区是真按钮，点击变输入框，回车/失焦即提交，Esc 取消。 */
function EditableRow({
  label,
  value,
  done,
  numeric,
  onCommit,
  autoEditSignal,
}: {
  label: string;
  value: string;
  done: boolean;
  numeric?: boolean;
  onCommit?: (v: string) => void;
  autoEditSignal?: number;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  const [highlight, setHighlight] = useState(false);
  const lastSignalRef = useRef(0);
  // 缺失芯片定位信号：打开编辑 + 蓝色高亮 2 秒（回调内 setState，lint 安全）。
  // 仅字段当前为空（缺失芯片的真实场景）才自动打开——防止卡片重挂载时旧信号把已填字段重新打开成编辑态。
  useEffect(() => {
    if (!autoEditSignal || autoEditSignal === lastSignalRef.current) return;
    lastSignalRef.current = autoEditSignal;
    if (!onCommit || value) return;
    queueMicrotask(() => {
      setText(value);
      setEditing(true);
      setHighlight(true);
      setTimeout(() => setHighlight(false), 2000);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅信号变化驱动，value 取点击时刻 prop
  }, [autoEditSignal]);

  if (!onCommit) return <FieldRow label={label} value={value} done={done} />;

  const commit = () => {
    setEditing(false);
    const v = text.trim();
    if (v !== value) onCommit(v);
  };

  return (
    <div className="flex items-center justify-between gap-3 py-1 text-sm">
      <span className="shrink-0 text-[var(--color-duo-wolf)]">{label}</span>
      {editing ? (
        <input
          autoFocus
          type={numeric ? "number" : "text"}
          min={numeric ? 1 : undefined}
          aria-label={`修改${label}`}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) commit();
            if (e.key === "Escape") {
              setText(value);
              setEditing(false);
            }
          }}
          className={`min-h-[44px] w-44 rounded-2xl border bg-white px-3 py-2 text-base text-[var(--color-duo-eel)] focus:outline-none ${highlight ? "border-[var(--color-duo-blue)] ring-4 ring-[var(--color-duo-blue)]/50" : "border-[var(--color-duo-blue)]"}`}
        />
      ) : (
        <button
          type="button"
          onClick={() => {
            setText(value);
            setEditing(true);
          }}
          aria-label={`修改${label}`}
          title="点击直接改"
          className={`min-h-[44px] max-w-[65%] rounded-2xl px-2 text-right transition hover:bg-[var(--color-duo-polar)] ${
            done ? "font-medium text-[var(--color-duo-eel)]" : "text-[var(--color-duo-blue-ink)]"
          }`}
        >
          {done ? value : "待补充 ✎"}
        </button>
      )}
    </div>
  );
}

function BlockTitle({ children }: { children: string }) {
  return <h4 className="text-sm font-bold text-[var(--color-duo-eel)]">{children}</h4>;
}

type DeltaBlock = "deliverables" | "schedule" | "money" | "guarantee";

/**
 * 《需求与协议草案》卡（8A 点改优先）：人话执行卡片占主视觉
 * ①交付清单 ②时间地点 ③金额分期 ④保障违约，全字段内联可改（手改值受保护不被 AI 覆盖）；
 * 完整全文折叠收纳；变动模块局部脉冲。发布门禁 = 主字段 + 必填引导全齐 + 分期合计 100。
 */
export default function ProtocolPreviewCard({
  draft,
  domainProfile,
  guidedFields,
  stages,
  liveProtocolPreview,
  photoFacts,
  missingLabels,
  missingItems,
  onLocateMissing,
  publishing,
  onStagesChange,
  onConfirm,
  onDraftChange,
  onGuidedChange,
  onPreviewChange,
  needsComparisonPhoto,
  onToggleComparisonPhoto,
  stagedEnabled,
  onToggleStaged,
  aiRecommendedStaged,
  priceSuggestion,
  allowProviderQuote,
  onToggleAllowProviderQuote,
  quoteMode = "A1",
  onQuoteModeChange, showProfessionalQuoteModes,
  focusSignal,
  privacyOnlineOnly,
  batch20Summary,
  locationSlot,
  advancedSlot,
}: ProtocolPreviewCardProps) {
  const [showFull, setShowFull] = useState(false);
  const [showBasis, setShowBasis] = useState(false);
  const [budgetHighlight, setBudgetHighlight] = useState(false);
  const [pulse, setPulse] = useState<DeltaBlock | null>(null);
  const [editingBudget, setEditingBudget] = useState(false);
  const [budgetText, setBudgetText] = useState("");
  const ready = missingLabels.length === 0;
  const stageSum = stages.reduce((s, x) => s + (Number(x.weightPct) || 0), 0);
  const stagesValid = stages.length > 0 && stageSum === 100;
  const gathered = guidedFields.filter((g) => g.value);
  const facts = (photoFacts ?? []).filter(Boolean);
  // 11 批隐私红线：上门按摩等身体隐私品类强制禁用完工对比照片（开关隐藏，改时间打卡/完成确认）。
  const privacySensitive = isPrivacySensitiveText(`${draft.category} ${domainProfile?.scene ?? ""}`);
  const needPhoto =
    !privacySensitive &&
    (needsComparisonPhoto ?? (facts.length > 0 || stages.some((s) => s.acceptance.includes("对比照片"))));
  const staged = stagedEnabled ?? stages.length > 1;
  // 12 批三级合规横幅：违法红线红色拦截并禁用发布；场景偏好琥珀色温和提醒（不禁用、不扣帽子）。
  const compliance = checkTextsCompliance(
    [
      ...(liveProtocolPreview?.responsibilities ?? []),
      ...(liveProtocolPreview?.breachNotes ?? []),
      ...gathered.map((g) => g.value),
    ],
    { category: draft.category, scene: domainProfile?.scene },
  );

  const setStage = (idx: number, patch: Partial<SuggestedStage>) =>
    onStagesChange(stages.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  const setWeight = (idx: number, v: number) => setStage(idx, { weightPct: v });
  const removeStage = (idx: number) => onStagesChange(stages.filter((_, i) => i !== idx));
  const addStage = () =>
    onStagesChange([...stages, { title: `新阶段${stages.length + 1}`, weightPct: 0, acceptance: "验收确认" }]);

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

  // STATE_DELTA 体感：各模块数据指纹变化时仅脉冲对应模块（首帧仅记录不脉冲）。
  const fpRef = useRef<Record<DeltaBlock, string> | null>(null);
  const fps: Record<DeltaBlock, string> = {
    deliverables: JSON.stringify([draft.category, liveProtocolPreview?.responsibilities ?? [], gathered.map((g) => [g.key, g.value]), facts]),
    schedule: JSON.stringify([draft.time, draft.area]),
    money: JSON.stringify([draft.budgetYuan, stages]),
    guarantee: JSON.stringify(liveProtocolPreview?.breachNotes ?? []),
  };
  useEffect(() => {
    const prev = fpRef.current;
    fpRef.current = fps;
    if (!prev) return;
    const changed = (Object.keys(fps) as DeltaBlock[]).find((k) => prev[k] !== fps[k]);
    if (!changed) return;
    setPulse(changed);
    const t = setTimeout(() => setPulse(null), 800);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fps 为每次渲染重算的指纹，effect 以其为变化源
  }, [fps.deliverables, fps.schedule, fps.money, fps.guarantee]);

  const blockCls = (k: DeltaBlock) =>
    `rounded-3xl p-3 transition ${pulse === k ? "duo-grow bg-[var(--color-duo-blue-mist)]/60" : ""}`;

  const amountOf = (pct: number) =>
    draft.budgetYuan > 0 ? `¥${Math.round((draft.budgetYuan * pct) / 100)}` : "¥—";

  // 缺失芯片点「预算」：打开预算编辑并蓝框高亮 2 秒。
  const lastBudgetSignalRef = useRef(0);
  useEffect(() => {
    if (!focusSignal || focusSignal.fieldLabel !== "预算金额" || focusSignal.n === lastBudgetSignalRef.current) return;
    lastBudgetSignalRef.current = focusSignal.n;
    if (draft.budgetYuan > 0) return;
    queueMicrotask(() => {
      setBudgetText(draft.budgetYuan > 0 ? String(draft.budgetYuan) : "");
      setEditingBudget(true);
      setBudgetHighlight(true);
      setTimeout(() => setBudgetHighlight(false), 2000);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 仅信号驱动
  }, [focusSignal]);

  const budgetGap = priceSuggestion ? classifyBudget(draft.budgetYuan, priceSuggestion) : null;

  const commitBudget = () => {
    setEditingBudget(false);
    const v = Number(budgetText);
    if (Number.isFinite(v) && v > 0 && v !== draft.budgetYuan) onDraftChange?.({ budgetYuan: Math.round(v) });
  };

  return (
    <div className="duo-card duo-rise flex h-full flex-col p-5" data-testid="protocol-preview">
      <div className="flex items-center gap-2">
        <h3 className="text-base font-bold text-[var(--color-duo-eel)]">需求与协议草案</h3>
        {domainProfile?.scene && (
          <span className="rounded-full bg-[var(--color-duo-green)] px-2.5 py-0.5 text-xs font-bold text-neutral-900">
            {domainProfile.scene}
          </span>
        )}
      </div>

      {!draft.category && !domainProfile ? (
        <p className="mt-4 text-sm leading-6 text-[var(--color-duo-wolf)]">
          在左侧说一句话或拍张现场照，AI 会边聊边把这张草案长出来，所有字段都可以直接在卡上点改。
        </p>
      ) : (
        <div className="mt-3 space-y-3">
          {domainProfile && domainProfile.focusTags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {domainProfile.focusTags.map((t) => (
                <span key={t} className={chipCls}>{t}</span>
              ))}
            </div>
          )}

          {/* ① 交付清单与核心要求 */}
          <section className={blockCls("deliverables")} data-block="deliverables">
            <BlockTitle>交付清单与核心要求</BlockTitle>
            <div className="mt-1 divide-y divide-[var(--color-duo-polar)]">
              <EditableRow
                label="服务类目"
                value={draft.category}
                done={!!draft.category}
                onCommit={onDraftChange ? (v) => onDraftChange({ category: v }) : undefined}
                autoEditSignal={focusSignal?.fieldLabel === "服务类目" ? focusSignal.n : 0}
              />
              {gathered.map((g) => (
                <EditableRow
                  key={g.key}
                  label={g.question.replace(/[？?]+$/, "")}
                  value={g.value}
                  done
                  onCommit={onGuidedChange ? (v) => onGuidedChange(g.key, v) : undefined}
                />
              ))}
            </div>
            {liveProtocolPreview && liveProtocolPreview.responsibilities.length > 0 && (
              <ul className="mt-1 space-y-1.5 text-sm leading-6 text-[var(--color-duo-wolf)]">
                {liveProtocolPreview.responsibilities.map((r, i) => (
                  <li key={i} className="flex items-start gap-1.5">
                    <span aria-hidden className="pt-2 text-[var(--color-duo-green-ink)]">✓</span>
                    {onPreviewChange ? (
                      <>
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
                      </>
                    ) : (
                      <span>{r}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {onPreviewChange && (
              <button
                type="button"
                onClick={() => addPreviewItem("responsibilities")}
                className="mt-1 inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-medium text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
              >
                ＋ 加一条交付要求
              </button>
            )}
            {facts.length > 0 && (
              <p className="mt-2 rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-blue-ink)]">
                <Camera className="mr-1 inline size-4" aria-hidden="true" />已识别现场：{facts.join("；")}
                {privacySensitive
                  ? "（隐私服务以时间打卡/完成确认，不拍对比照）。"
                  : "。验收时须提供完工现场对比照片。"}
              </p>
            )}
            {privacySensitive ? (
              <p className="mt-2 rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2.5 text-sm leading-6 text-[var(--color-duo-wolf)]" data-testid="privacy-no-photo">
                完工凭证：时间打卡 / 完成确认（隐私服务不拍对比照片）
              </p>
            ) : onToggleComparisonPhoto && (
              <button
                type="button"
                role="switch"
                aria-checked={needPhoto}
                onClick={() => onToggleComparisonPhoto(!needPhoto)}
                className="mt-2 flex min-h-[44px] w-full items-center justify-between rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 text-sm text-[var(--color-duo-eel)] shadow-sm"
              >
                <span>完工对比照片</span>
                <span className={`font-bold ${needPhoto ? "text-[var(--color-duo-green-ink)]" : "text-[var(--color-duo-hare)]"}`}>
                  {needPhoto ? "需要 ●" : "不需要 ○"}
                </span>
              </button>
            )}
          </section>

          {/* ② 时间与地点约定 */}
          <section className={blockCls("schedule")} data-block="schedule">
            <BlockTitle>时间与地点约定</BlockTitle>
            <div className="mt-1 divide-y divide-[var(--color-duo-polar)]">
              <EditableRow
                label="期望时间"
                value={draft.time}
                done={!!draft.time}
                onCommit={onDraftChange ? (v) => onDraftChange({ time: v }) : undefined}
                autoEditSignal={focusSignal?.fieldLabel === "期望时间" ? focusSignal.n : 0}
              />
              <EditableRow
                label="服务地点"
                value={draft.area}
                done={!!draft.area}
                onCommit={onDraftChange ? (v) => onDraftChange({ area: v }) : undefined}
                autoEditSignal={focusSignal?.fieldLabel === "服务地点" ? focusSignal.n : 0}
              />
            </div>
            {/* 22A 地点唯一数据源：精确定位/门牌子行与商圈行同卡同源，不再双框双状态分裂 */}
            {locationSlot}
          </section>

          {/* ③ 总金额、平台保障状态与分期里程碑 */}
          <section className={blockCls("money")} data-block="money">
            <div className="flex items-center justify-between gap-2">
              <BlockTitle>金额与分期验收</BlockTitle>
              {onDraftChange && !editingBudget ? (
                <button
                  type="button"
                  onClick={() => {
                    setBudgetText(draft.budgetYuan > 0 ? String(draft.budgetYuan) : "");
                    setEditingBudget(true);
                  }}
                  aria-label="修改预算"
                  title="点击直接改预算"
                  className="min-h-[44px] rounded-2xl px-2 text-base font-bold text-[var(--color-duo-eel)] hover:bg-[var(--color-duo-polar)]"
                >
                  {draft.budgetYuan > 0 ? `¥${draft.budgetYuan}` : "预算待补充 ✎"}
                </button>
              ) : editingBudget ? (
                <input
                  autoFocus
                  type="number"
                  min={1}
                  aria-label="预算金额"
                  value={budgetText}
                  onChange={(e) => setBudgetText(e.target.value)}
                  onBlur={commitBudget}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) commitBudget();
                    if (e.key === "Escape") setEditingBudget(false);
                  }}
                  className={`min-h-[44px] w-32 rounded-2xl border bg-white px-3 py-2 text-base focus:outline-none ${budgetHighlight ? "border-[var(--color-duo-blue)] ring-4 ring-[var(--color-duo-blue)]/50" : "border-[var(--color-duo-blue)]"}`}
                />
              ) : (
                <span className="text-base font-bold text-[var(--color-duo-eel)]">
                  {draft.budgetYuan > 0 ? `¥${draft.budgetYuan}` : "待补充"}
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-[var(--color-duo-wolf)]">
              全款由平台保障 · 验收后逐期放款（金额按占比自动折算）
            </p>
            {priceSuggestion && (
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
                      当前预算 ¥{draft.budgetYuan} 低于同类需求常见参考价（¥{priceSuggestion.minYuan}–¥{priceSuggestion.maxYuan}），接单率可能较低。
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => onDraftChange?.({ budgetYuan: priceSuggestion.recommendedYuan })}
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
                          onClick={() => onDraftChange?.({ budgetYuan: amount })}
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
            )}
            {onToggleStaged && (
              <button
                type="button"
                role="switch"
                aria-checked={staged}
                aria-label="分期验收付款"
                onClick={() => onToggleStaged(!staged)}
                className="mt-2 flex min-h-[44px] w-full items-center justify-between rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 text-sm text-[var(--color-duo-eel)] shadow-sm"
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
            {showProfessionalQuoteModes !== false && onQuoteModeChange && (
              <div className="mt-3" data-testid="quote-mode-control">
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
                      className={`min-h-[44px] rounded-2xl border px-3 py-1.5 text-left shadow-sm ${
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
            )}
            {!staged ? (
              <p className="mt-2 rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2.5 text-sm leading-6 text-[var(--color-duo-wolf)]" data-testid="single-stage-summary">
                整单完工一次验收放款 ¥{draft.budgetYuan > 0 ? draft.budgetYuan : "—"}（服务方按「到达现场 →
                开始服务 → 结束离开」完成后，由您确认一次放款 100%）
                {stages[0]?.acceptance ? ` · 验收凭证：${stages[0].acceptance}` : ""}
              </p>
            ) : stages.length > 0 ? (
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
            ) : (
              <p className="mt-1 text-sm text-[var(--color-duo-hare)]">分期建议随对话生成中，也可点下方「加一期」自建。</p>
            )}
            {stages.length === 0 && (
              <button
                type="button"
                onClick={addStage}
                className="mt-2 inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-medium text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
              >
                ＋ 加一期（100%）
              </button>
            )}
          </section>

          {/* ④ 行业保障与违约赔付摘要 */}
          <section className={blockCls("guarantee")} data-block="guarantee">
            <BlockTitle>行业保障与违约赔付</BlockTitle>
            {batch20Summary && (
              <p className="mt-1 rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-blue-ink)]" data-testid="preview-batch20-summary">
                {batch20Summary}
              </p>
            )}
            {liveProtocolPreview && liveProtocolPreview.breachNotes.length > 0 ? (
              <ul className="mt-1 space-y-1.5 text-sm leading-6 text-[var(--color-duo-wolf)]">
                {liveProtocolPreview.breachNotes.map((b, i) => (
                  <li key={i} className="flex items-start gap-1.5">
                    {onPreviewChange ? (
                      <>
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
                      </>
                    ) : (
                      <span>{b}</span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">按平台统一规则处理</p>
            )}
            {onPreviewChange && (
              <button
                type="button"
                onClick={() => addPreviewItem("breachNotes")}
                className="mt-1 inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-medium text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
              >
                ＋ 加一条违约说明
              </button>
            )}
            <p className="mt-1 text-xs text-[var(--color-duo-hare)]">
              退款金额由合同规则核计算（仲裁裁决额除外），争议以协议与证据为准。
            </p>
          </section>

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

      {/* 22A 高级约定抽屉：低频定制项统一收纳于卡片底部，默认不展开 */}
      {advancedSlot}

      <div className="mt-auto pt-5">
        {missingItems && missingItems.length > 0 ? (
          <div className="pb-2" data-testid="missing-checklist">
            <p className="text-xs font-medium text-red-600">还差以下项，点任意一项去补齐：</p>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {missingItems.map((it) => (
                <button
                  key={it.key}
                  type="button"
                  onClick={() => onLocateMissing?.(it.key)}
                  className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-red-50 px-3 text-xs font-medium text-red-700"
                >
                  · {it.label}
                </button>
              ))}
              {!stagesValid && stages.length > 0 && (
                <span className="inline-flex min-h-[44px] items-center rounded-full bg-red-50 px-3 text-xs font-medium text-red-700">
                  分期合计须 100%（当前 {stageSum}%）
                </span>
              )}
            </div>
          </div>
        ) : (
          !ready && (
            <p className="pb-2 text-xs text-[var(--color-duo-wolf)]">
              还差：{missingLabels.join("、")}（点卡片上带 ✎ 的值可直接改）
            </p>
          )
        )}
        {compliance.tier === "hard" && (
          <p
            className="mb-2 rounded-2xl bg-red-50 px-3 py-2.5 text-sm leading-6 text-red-700"
            role="alert"
            data-testid="compliance-warning"
          >
            {COMPLIANCE_MESSAGE}
          </p>
        )}
        {compliance.tier === "soft" && (
          <p
            className="mb-2 rounded-2xl bg-amber-50 px-3 py-2.5 text-sm leading-6 text-amber-800"
            role="status"
            data-testid="compliance-notice"
          >
            {SOFT_COMPLIANCE_MESSAGE}
          </p>
        )}
        <p className="mb-2 text-xs leading-5 text-[var(--color-duo-hare)]" data-testid="draft-privacy-note" role="note">
          {privacyOnlineOnly
            ? "本单为纯线上服务，服务在云端交付，不涉及门牌展示。"
            : "精确门牌仅在服务期间向接单服务方展示，结案 24 小时后自动脱敏隐藏。"}
        </p>
        <button
          onClick={onConfirm}
          disabled={!ready || !stagesValid || publishing || budgetGap?.kind === "belowFloor" || compliance.tier === "hard"}
          title={
            compliance.tier === "hard"
              ? COMPLIANCE_MESSAGE
              : budgetGap?.kind === "belowFloor"
                ? `预算低于平台最低保障价 ¥${priceSuggestion?.floorYuan}`
                : undefined
          }
          className="inline-flex min-h-[48px] w-full items-center justify-center rounded-full bg-[var(--color-duo-green)] px-5 py-2.5 text-sm font-bold text-neutral-900 shadow-sm transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40 active:scale-[0.98]"
        >
          {publishing ? "发布中…" : "确认协议草案并发布匹配 →"}
        </button>
      </div>
    </div>
  );
}
