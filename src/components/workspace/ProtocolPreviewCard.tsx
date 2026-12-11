"use client";

import { useEffect, useRef, useState } from "react";
import type {
  DomainProfile,
  GuidedField,
  LiveProtocolPreview,
  SuggestedStage,
  TalkDraft,
} from "@/base/order/publish-draft";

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
  publishing: boolean;
  onStagesChange: (stages: SuggestedStage[]) => void;
  onConfirm: () => void;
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

function BlockTitle({ children }: { children: string }) {
  return <h4 className="text-sm font-bold text-[var(--color-duo-eel)]">{children}</h4>;
}

type DeltaBlock = "deliverables" | "schedule" | "money" | "guarantee";

/**
 * 实时生长的《智能协议草案》卡（6 批 80/20）：人话执行卡片占主视觉
 * ①交付清单与核心要求 ②时间与地点 ③金额/担保/分期里程碑 ④行业保障与违约摘要；
 * 完整草案全文收进底部折叠面板（默认折叠）。变动模块局部脉冲（STATE_DELTA 体感）。
 * 分期权重可微调（合计须 100），金额为确定性折算（预算×占比），完备后主按钮亮起。
 */
export default function ProtocolPreviewCard({
  draft,
  domainProfile,
  guidedFields,
  stages,
  liveProtocolPreview,
  photoFacts,
  missingLabels,
  publishing,
  onStagesChange,
  onConfirm,
}: ProtocolPreviewCardProps) {
  const [showFull, setShowFull] = useState(false);
  const [pulse, setPulse] = useState<DeltaBlock | null>(null);
  const ready = missingLabels.length === 0;
  const stageSum = stages.reduce((s, x) => s + (Number(x.weightPct) || 0), 0);
  const stagesValid = stages.length > 0 && stageSum === 100;
  const gathered = guidedFields.filter((g) => g.value);
  const facts = (photoFacts ?? []).filter(Boolean);

  const setWeight = (idx: number, v: number) =>
    onStagesChange(stages.map((s, i) => (i === idx ? { ...s, weightPct: v } : s)));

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

  return (
    <div className="duo-card duo-rise flex h-full flex-col p-5" data-testid="protocol-preview">
      <div className="flex items-center gap-2">
        <h3 className="text-base font-bold text-[var(--color-duo-eel)]">智能协议草案</h3>
        {domainProfile?.scene && (
          <span className="rounded-full bg-[var(--color-duo-green)] px-2.5 py-0.5 text-xs font-bold text-neutral-900">
            {domainProfile.scene}
          </span>
        )}
      </div>

      {!draft.category && !domainProfile ? (
        <p className="mt-4 text-sm leading-6 text-[var(--color-duo-wolf)]">
          在左侧说一句话或拍张现场照，AI 会边聊边把这张草案长出来：行业侧重点、验收分期与权责要点都会实时同步到这里。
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
              <FieldRow label="服务类目" value={draft.category} done={!!draft.category} />
              {gathered.map((g) => (
                <FieldRow key={g.key} label={g.question.replace(/[？?]+$/, "")} value={g.value} done />
              ))}
            </div>
            {liveProtocolPreview && liveProtocolPreview.responsibilities.length > 0 && (
              <ul className="mt-1 space-y-1 text-sm leading-6 text-[var(--color-duo-wolf)]">
                {liveProtocolPreview.responsibilities.map((r) => (
                  <li key={r} className="flex gap-1.5">
                    <span aria-hidden className="text-[var(--color-duo-green-ink)]">✓</span>
                    <span>{r}</span>
                  </li>
                ))}
              </ul>
            )}
            {facts.length > 0 && (
              <p className="mt-2 rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-blue-ink)]">
                📷 已识别现场：{facts.join("；")}。验收时须提供完工现场对比照片。
              </p>
            )}
          </section>

          {/* ② 时间与地点约定 */}
          <section className={blockCls("schedule")} data-block="schedule">
            <BlockTitle>时间与地点约定</BlockTitle>
            <div className="mt-1 divide-y divide-[var(--color-duo-polar)]">
              <FieldRow label="期望时间" value={draft.time} done={!!draft.time} />
              <FieldRow label="服务地点" value={draft.area} done={!!draft.area} />
            </div>
          </section>

          {/* ③ 总金额、担保状态与分期里程碑 */}
          <section className={blockCls("money")} data-block="money">
            <div className="flex items-center justify-between gap-2">
              <BlockTitle>金额与分期验收</BlockTitle>
              <span className="text-base font-bold text-[var(--color-duo-eel)]">
                {draft.budgetYuan > 0 ? `¥${draft.budgetYuan}` : "待补充"}
              </span>
            </div>
            <p className="mt-0.5 text-xs text-[var(--color-duo-wolf)]">
              平台全款担保 · 验收后逐期放款（金额按占比自动折算）
            </p>
            {stages.length > 0 ? (
              <div className="mt-2 space-y-2">
                {stages.map((s, i) => (
                  <div key={i} className="flex items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[var(--color-duo-wolf)]" title={s.acceptance}>
                        {s.title} · {amountOf(Number(s.weightPct) || 0)}
                      </span>
                      <span className="block truncate text-xs text-[var(--color-duo-hare)]" title={s.acceptance}>
                        凭证：{s.acceptance}
                      </span>
                    </span>
                    <div className="h-2 w-16 shrink-0 overflow-hidden rounded-full bg-[var(--color-duo-polar)] sm:w-24">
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
                  </div>
                ))}
                <p className={`text-xs ${stagesValid ? "text-[var(--color-duo-green-ink)]" : "text-red-600"}`}>
                  分期合计 {stageSum}%{stagesValid ? "" : "（须调整为 100% 才能发布）"}
                </p>
              </div>
            ) : (
              <p className="mt-1 text-sm text-[var(--color-duo-hare)]">分期建议随对话生成中</p>
            )}
          </section>

          {/* ④ 行业保障与违约赔付摘要 */}
          <section className={blockCls("guarantee")} data-block="guarantee">
            <BlockTitle>行业保障与违约赔付</BlockTitle>
            {liveProtocolPreview && liveProtocolPreview.breachNotes.length > 0 ? (
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm leading-6 text-[var(--color-duo-wolf)]">
                {liveProtocolPreview.breachNotes.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">按平台统一规则处理</p>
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

      <div className="mt-auto pt-5">
        {!ready && (
          <p className="pb-2 text-xs text-[var(--color-duo-wolf)]">
            还差：{missingLabels.join("、")}（在左侧继续回答即可）
          </p>
        )}
        <button
          onClick={onConfirm}
          disabled={!ready || !stagesValid || publishing}
          className="inline-flex min-h-[48px] w-full items-center justify-center rounded-full bg-[var(--color-duo-green)] px-5 py-2.5 text-sm font-bold text-neutral-900 shadow-sm transition hover:brightness-105 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {publishing ? "发布中…" : "确认协议草案并发布匹配 →"}
        </button>
      </div>
    </div>
  );
}
