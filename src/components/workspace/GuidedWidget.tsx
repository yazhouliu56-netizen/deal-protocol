"use client";

/**
 * 声明式 GenUI 微件渲染器（6 批）：只映射预注册白名单组件，绝不注入未校验 HTML。
 * - chips / time_slot：快捷选项芯片（点击即以「关于『问题』：选项」回送 interpret）
 * - toggle：双态开关（两选项分段切换，如包工包料/是否需要对比图）
 * - number_step / stage_ratio：步进数字（stage_ratio 带 % 后缀，分期合计仍由预览卡 100% 校验）
 * - text / 非法类型：回落为「打字或语音回答」提示（resolveGuidedWidget 已收口）
 */
import { useState } from "react";
import {
  resolveGuidedWidget,
  type GuidedField,
} from "@/base/order/publish-draft";

export interface GuidedWidgetProps {
  field: GuidedField;
  disabled?: boolean;
  onAnswer: (text: string) => void;
}

const chipBtn =
  "inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-3.5 py-1.5 text-sm text-[var(--color-duo-blue-ink)] shadow-sm transition hover:bg-[var(--color-duo-blue-mist)] disabled:opacity-50";

function answerText(field: GuidedField, value: string): string {
  return `关于「${field.question}」：${value}`;
}

export default function GuidedWidget({ field, disabled, onAnswer }: GuidedWidgetProps) {
  const kind = resolveGuidedWidget(field);
  const [num, setNum] = useState<number>(0);

  if (field.value) {
    return <p className="mt-1 text-sm text-[var(--color-duo-blue-ink)]">已确认：{field.value}</p>;
  }

  if (kind === "chips" || kind === "time_slot") {
    return (
      <div className="mt-2 flex flex-wrap gap-1.5" data-widget={kind}>
        {field.options.map((o) => (
          <button
            key={o}
            type="button"
            disabled={disabled}
            onClick={() => onAnswer(answerText(field, o))}
            className={chipBtn}
          >
            {o}
          </button>
        ))}
      </div>
    );
  }

  if (kind === "toggle") {
    const opts = field.options.length >= 2 ? [field.options[0], field.options[1]] : ["是", "否"];
    return (
      <div className="mt-2 flex flex-wrap gap-1.5" data-widget="toggle" role="group" aria-label={field.question}>
        {opts.map((o) => (
          <button
            key={o}
            type="button"
            disabled={disabled}
            aria-pressed={false}
            onClick={() => onAnswer(answerText(field, o))}
            className={`${chipBtn} aria-pressed:bg-[var(--color-duo-blue-mist)]`}
          >
            {o}
          </button>
        ))}
      </div>
    );
  }

  if (kind === "number_step" || kind === "stage_ratio") {
    const step = kind === "stage_ratio" ? 5 : 1;
    const max = kind === "stage_ratio" ? 100 : 99999;
    const clamp = (v: number) => Math.min(max, Math.max(0, Number.isFinite(v) ? v : 0));
    return (
      <div className="mt-2 flex flex-wrap items-center gap-1.5" data-widget={kind}>
        <button
          type="button"
          disabled={disabled}
          aria-label="减小"
          onClick={() => setNum((v) => clamp(v - step))}
          className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border border-[var(--color-duo-swan)] bg-white text-lg text-[var(--color-duo-eel)] shadow-sm disabled:opacity-50"
        >
          −
        </button>
        <input
          type="number"
          aria-label={field.question}
          className="w-20 rounded-xl border border-[var(--color-duo-swan)] px-2 py-2 text-center text-base"
          value={num}
          min={0}
          max={max}
          onChange={(e) => setNum(clamp(Number(e.target.value)))}
        />
        <button
          type="button"
          disabled={disabled}
          aria-label="增大"
          onClick={() => setNum((v) => clamp(v + step))}
          className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full border border-[var(--color-duo-swan)] bg-white text-lg text-[var(--color-duo-eel)] shadow-sm disabled:opacity-50"
        >
          ＋
        </button>
        {kind === "stage_ratio" && <span className="text-sm text-[var(--color-duo-hare)]">%</span>}
        <button
          type="button"
          disabled={disabled || num <= 0}
          onClick={() => onAnswer(answerText(field, kind === "stage_ratio" ? `${num}%` : String(num)))}
          className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-blue)] px-4 py-1.5 text-sm font-medium text-white shadow-sm transition hover:brightness-105 disabled:opacity-50"
        >
          确认
        </button>
        {kind === "stage_ratio" && (
          <span className="text-xs text-[var(--color-duo-hare)]">分期合计以右侧草案为准（须 100%）</span>
        )}
      </div>
    );
  }

  // text 与一切回落形态：不渲染可注入内容，只给回答引导。
  return <p className="mt-1 text-xs text-[var(--color-duo-hare)]">在下方直接打字或语音回答这题</p>;
}
