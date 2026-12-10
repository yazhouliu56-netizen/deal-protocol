"use client";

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
  /** 缺失的主字段中文标签（如 ["时间","预算"]），空 = 已完备。 */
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

/**
 * 实时生长的《智能协议草案》预览卡（5B）：随对话增量高亮刷新；
 * 分期权重可直接微调（合计须 100 才可发布），完备后主按钮亮起确认发单。
 */
export default function ProtocolPreviewCard({
  draft,
  domainProfile,
  guidedFields,
  stages,
  liveProtocolPreview,
  missingLabels,
  publishing,
  onStagesChange,
  onConfirm,
}: ProtocolPreviewCardProps) {
  const ready = missingLabels.length === 0;
  const stageSum = stages.reduce((s, x) => s + (Number(x.weightPct) || 0), 0);
  const stagesValid = stages.length > 0 && stageSum === 100;
  const gathered = guidedFields.filter((g) => g.value);

  const setWeight = (idx: number, v: number) =>
    onStagesChange(stages.map((s, i) => (i === idx ? { ...s, weightPct: v } : s)));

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
          在左侧说一句话，AI 会边聊边把这张草案长出来：行业侧重点、验收分期与权责要点都会实时同步到这里。
        </p>
      ) : (
        <>
          {domainProfile && domainProfile.focusTags.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {domainProfile.focusTags.map((t) => (
                <span key={t} className={chipCls}>{t}</span>
              ))}
            </div>
          )}

          <div className="mt-3 divide-y divide-[var(--color-duo-polar)]">
            <FieldRow label="服务类目" value={draft.category} done={!!draft.category} />
            <FieldRow label="期望时间" value={draft.time} done={!!draft.time} />
            <FieldRow label="服务地点" value={draft.area} done={!!draft.area} />
            <FieldRow label="预算" value={draft.budgetYuan > 0 ? `¥${draft.budgetYuan}` : ""} done={draft.budgetYuan > 0} />
            {gathered.map((g) => (
              <FieldRow key={g.key} label={g.question.replace(/[？?]+$/, "")} value={g.value} done />
            ))}
          </div>

          {liveProtocolPreview && (
            <div className="mt-3 space-y-2 text-sm leading-6 text-[var(--color-duo-wolf)]">
              <p>
                <span className="font-medium text-[var(--color-duo-eel)]">权责要点：</span>
                {liveProtocolPreview.responsibilities.join("；") || "随对话生成中"}
              </p>
              <p>
                <span className="font-medium text-[var(--color-duo-eel)]">违约保障：</span>
                {liveProtocolPreview.breachNotes.join("；") || "按平台统一规则"}
              </p>
            </div>
          )}

          {stages.length > 0 && (
            <div className="mt-4">
              <div className="flex items-center justify-between">
                <span className="text-sm font-medium text-[var(--color-duo-eel)]">验收分期（可微调权重）</span>
                <span className={`text-xs ${stagesValid ? "text-[var(--color-duo-green-ink)]" : "text-red-600"}`}>
                  合计 {stageSum}%
                </span>
              </div>
              <div className="mt-2 space-y-2">
                {stages.map((s, i) => (
                  <div key={i} className="flex items-center gap-2 text-sm">
                    <span className="min-w-0 flex-1 truncate text-[var(--color-duo-wolf)]" title={s.acceptance}>
                      {s.title}
                    </span>
                    <div className="h-2 w-24 shrink-0 overflow-hidden rounded-full bg-[var(--color-duo-polar)]">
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
                      className="w-16 shrink-0 rounded-lg border border-[var(--color-duo-swan)] px-2 py-1 text-base"
                      value={s.weightPct}
                      onChange={(e) => setWeight(i, Number(e.target.value))}
                    />
                    <span className="shrink-0 text-xs text-[var(--color-duo-hare)]">%</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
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
