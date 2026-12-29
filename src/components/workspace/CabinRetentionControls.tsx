"use client";

/**
 * 批13 拆分：对话舱发单进阶开关区（极速直签（干完确认再扣款） / 周期重复 / 复约定向横幅 + 极速直签透明确认弹窗）。
 * 纯结构搬移，状态仍由 AiDemandCabin 持有，data-testid 与文案逐字不变。
 */
import ConfirmDialog from "./ConfirmDialog";
import { Calendar, Target, Zap } from "lucide-react";
import type { QuoteMode } from "@/lib/demand/draft-to-demand";

export interface CabinRetentionControlsProps {
  rebookTarget: { providerId: string; name: string; contractId: string } | null;
  onClearRebookTarget: () => void;
  preAuthorized: boolean;
  onPreAuthorizedChange: (v: boolean) => void;
  quoteMode: QuoteMode;
  recurringOn: boolean;
  onRecurringOnChange: (v: boolean) => void;
  recurringFreq: "weekly" | "biweekly" | "monthly";
  onRecurringFreqChange: (v: "weekly" | "biweekly" | "monthly") => void;
  recurringCycles: number;
  onRecurringCyclesChange: (v: number) => void;
  preauthConfirmOpen: boolean;
  onPreauthConfirmCancel: () => void;
  onPreauthConfirm: () => void;
}

export default function CabinRetentionControls(props: CabinRetentionControlsProps) {
  const {
    rebookTarget, onClearRebookTarget, preAuthorized, onPreAuthorizedChange, quoteMode,
    recurringOn, onRecurringOnChange, recurringFreq, onRecurringFreqChange,
    recurringCycles, onRecurringCyclesChange, preauthConfirmOpen,
    onPreauthConfirmCancel, onPreauthConfirm,
  } = props;
  return (
    <>
      {/* 批12 发单进阶开关：极速直签（干完确认再扣款） / 周期重复 / 复约定向横幅 */}
      <section className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-4 shadow-sm" data-testid="cabin-retention-controls">
        {rebookTarget && (
          <div className="mb-3 flex flex-wrap items-center gap-2 rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-sm text-[var(--color-duo-blue-ink)]" data-testid="rebook-target-banner" role="status">
            <span className="inline-flex items-center gap-1 font-bold"><Target className="size-4" aria-hidden="true" />正在定向预约：{rebookTarget.name}，优先推送给 TA（24 小时保护期）</span>
            <button
              type="button"
              data-testid="rebook-cancel-target"
              onClick={onClearRebookTarget}
              className="inline-flex min-h-[36px] items-center rounded-full bg-white px-3 text-xs font-bold text-[var(--color-duo-blue-ink)]"
            >
              取消定向，改为公开大厅
            </button>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-bold text-[var(--color-duo-eel)]">
            <input
              type="checkbox"
              data-testid="preauth-toggle"
              checked={preAuthorized}
              disabled={quoteMode !== "A1"}
              onChange={(e) => onPreAuthorizedChange(e.target.checked)}
              className="size-4"
            />
            <Zap className="size-4 text-amber-500" aria-hidden="true" />接单即自动平台保障生效（极速直签）
          </label>
          <label className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-bold text-[var(--color-duo-eel)]">
            <input
              type="checkbox"
              data-testid="recurring-toggle"
              checked={recurringOn}
              onChange={(e) => onRecurringOnChange(e.target.checked)}
              className="size-4"
            />
            <Calendar className="size-4 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />周期重复服务
          </label>
          {recurringOn && (
            <>
              <select
                aria-label="周期重复频率"
                data-testid="recurring-freq"
                value={recurringFreq}
                onChange={(e) => onRecurringFreqChange(e.target.value as "weekly" | "biweekly" | "monthly")}
                className="min-h-[44px] rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-medium text-[var(--color-duo-eel)]"
              >
                <option value="weekly">每周一次</option>
                <option value="biweekly">每两周一次</option>
                <option value="monthly">每月一次</option>
              </select>
              <label className="inline-flex min-h-[44px] items-center gap-1.5 text-xs font-bold text-[var(--color-duo-wolf)]">
                共
                <input
                  aria-label="周期总次数"
                  data-testid="recurring-cycles"
                  type="number"
                  min={2}
                  max={12}
                  value={recurringCycles}
                  onChange={(e) => onRecurringCyclesChange(Math.max(2, Math.min(12, Number(e.target.value) || 2)))}
                  className="min-h-[44px] w-16 rounded-full border border-[var(--color-duo-swan)] bg-white px-2 text-center text-base text-[var(--color-duo-eel)]"
                />
                期
              </label>
            </>
          )}
        </div>
        <p className="mt-2 text-xs leading-5 text-[var(--color-duo-wolf)]">
          {preAuthorized && quoteMode === "A1"
            ? "⚡ 极速直签：发布时暂不扣款，有人接单瞬间自动完成全款平台暂存生效；无人接单取消或过期不产生真实交易。¥1 诚意发布金（如适用）仍按既有规则独立校验，成交付款到平台暂存后自动退回。"
            : "极速直签仅适用于「快接直签」模式：有人接单瞬间自动平台暂存生效，跳过二次付款。"}
          {recurringOn ? " 按次付款到平台暂存，绝不提前一次性扣完，随时可暂停或停止后续周期。" : ""}
        </p>
      </section>
      <ConfirmDialog
        open={preauthConfirmOpen}
        title="确认开启极速直签（干完确认再扣款）？"
        confirmLabel="确认发布（暂不扣款）"
        onCancel={onPreauthConfirmCancel}
        onConfirm={onPreauthConfirm}
        body={
          <div className="space-y-2 text-sm leading-6 text-[var(--color-duo-eel)]">
            <p><b>暂不扣款</b>：现在不会产生任何真实交易（仅预锁定，成交付款到平台暂存后生效）。</p>
            <p>有人<b>接单瞬间</b>将自动完成全款平台暂存生效，服务方直接开始服务，无需你再手动付款一次。</p>
            <p>无人接单时取消或过期，不产生真实交易；¥1 诚意发布金（如适用）按既有规则独立校验，成交付款到平台暂存后自动原路退回。</p>
          </div>
        }
      />
    </>
  );
}
