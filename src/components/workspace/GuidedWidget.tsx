"use client";

/**
 * 声明式 GenUI 微件渲染器（6 批白名单 + 8A 真控件化）：只映射预注册组件，绝不注入未校验 HTML。
 * - chips / time_slot：快捷选项芯片（点击即以「短标签：选项」回送 interpret）
 * - toggle：双态开关（真实选中态 + aria-pressed）
 * - number_step / stage_ratio：步进数字（busy 时整组禁用，含输入框）
 * - text / 非法类型回落：卡内真实输入框（回车提交），可选语音小钮——不再有假提示
 */
import { useState } from "react";
import {
  appendGuidedCustomValue,
  formatGuidedAnswer,
  resolveGuidedWidget,
  splitGuidedMultiValue,
  toggleGuidedMultiValue,
  type GuidedField,
} from "@/base/order/publish-draft";

export interface GuidedWidgetProps {
  field: GuidedField;
  disabled?: boolean;
  onAnswer: (text: string) => void;
  /** 可选：语音回答入口（父级接 useVoiceConversation 后把转写文本当本项答案回送）。 */
  onVoiceAnswer?: (field: GuidedField) => void;
}

const chipBtn =
  "inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-3.5 py-1.5 text-sm text-[var(--color-duo-blue-ink)] shadow-sm transition hover:bg-[var(--color-duo-blue-mist)] disabled:opacity-50";

function answerText(field: GuidedField, value: string): string {
  return formatGuidedAnswer(field, value);
}

export default function GuidedWidget({ field, disabled, onAnswer, onVoiceAnswer }: GuidedWidgetProps) {
  const kind = resolveGuidedWidget(field);
  const [num, setNum] = useState<number>(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [draftText, setDraftText] = useState("");
  const [showCustom, setShowCustom] = useState(false);
  // 第2A刀多选本地态：勾选只改本地，点「确认多选」才按统一口径回送；自定义段与预设段不互顶。
  const [multiParts, setMultiParts] = useState<string[]>(() => splitGuidedMultiValue(field.value));
  const [prevFieldValue, setPrevFieldValue] = useState(field.value);
  if (field.value !== prevFieldValue) {
    setPrevFieldValue(field.value);
    setMultiParts(splitGuidedMultiValue(field.value));
  }

  if (field.multiple) {
    const customParts = multiParts.filter((p) => !field.options.includes(p));
    const submitMulti = () => {
      const joined = multiParts.join("；");
      if (!joined || disabled) return;
      onAnswer(answerText(field, joined));
    };
    const addCustom = () => {
      const t = draftText.trim();
      if (!t || disabled) return;
      setMultiParts(splitGuidedMultiValue(appendGuidedCustomValue(multiParts.join("；"), t)));
      setDraftText("");
    };
    return (
      <div data-widget="chips" data-testid={`guided-multi-${field.key}`}>
        <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={field.question}>
          {field.options.map((o) => {
            const on = multiParts.includes(o);
            return (
              <button
                key={o}
                type="button"
                disabled={disabled}
                aria-pressed={on}
                onClick={() => setMultiParts(splitGuidedMultiValue(toggleGuidedMultiValue(multiParts.join("；"), o)))}
                className={`${chipBtn} ${on ? "bg-[var(--color-duo-blue-mist)] font-bold" : ""}`}
              >
                {o}
              </button>
            );
          })}
          {customParts.map((p) => (
            <button
              key={p}
              type="button"
              disabled={disabled}
              aria-pressed="true"
              onClick={() => setMultiParts(splitGuidedMultiValue(toggleGuidedMultiValue(multiParts.join("；"), p)))}
              className={`${chipBtn} bg-[var(--color-duo-blue-mist)] font-bold`}
            >
              {p}
            </button>
          ))}
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          <input
            value={draftText}
            disabled={disabled}
            onChange={(e) => setDraftText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) addCustom(); }}
            placeholder="补充自定义禁忌，回车加入"
            aria-label={`自定义补充：${field.question}`}
            className="min-h-[44px] min-w-0 flex-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)] disabled:opacity-50"
          />
          <button
            type="button"
            disabled={disabled || !draftText.trim()}
            onClick={addCustom}
            className="inline-flex min-h-[44px] shrink-0 items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)] shadow-sm disabled:opacity-40"
          >
            加入自定义
          </button>
          <button
            type="button"
            disabled={disabled || multiParts.length === 0}
            onClick={submitMulti}
            className="inline-flex min-h-[44px] shrink-0 items-center rounded-full bg-[var(--color-duo-green)] px-3.5 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-40"
          >
            确认多选
          </button>
        </div>
      </div>
    );
  }

  if (field.value) {
    return <p className="mt-1 text-sm text-[var(--color-duo-blue-ink)]">已确认：{field.value}</p>;
  }

  if (kind === "chips" || kind === "time_slot") {
    const submitCustom = () => {
      const t = draftText.trim();
      if (!t || disabled) return;
      onAnswer(answerText(field, t));
      setDraftText("");
      setShowCustom(false);
    };
    return (
      <div data-widget={kind}>
        <div className="mt-2 flex flex-wrap gap-1.5">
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
          {/* 10 批：所有选择题末尾标配自定义入口，绝不让用户被固定选项框死 */}
          <button
            type="button"
            disabled={disabled}
            aria-expanded={showCustom}
            onClick={() => setShowCustom((v) => !v)}
            className="inline-flex min-h-[44px] items-center rounded-full border border-dashed border-[var(--color-duo-blue)] bg-white px-3.5 py-1.5 text-sm text-[var(--color-duo-blue-ink)] shadow-sm disabled:opacity-50"
          >
            ✎ 其他 / 自定义填写
          </button>
        </div>
        {showCustom && (
          <div className="mt-2 flex items-center gap-1.5">
            <input
              autoFocus
              value={draftText}
              disabled={disabled}
              onChange={(e) => setDraftText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) submitCustom();
              }}
              placeholder="输入你的自定义答案，回车确认"
              aria-label={`自定义回答：${field.question}`}
              className="min-h-[44px] min-w-0 flex-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)] disabled:opacity-50"
            />
            {onVoiceAnswer && (
              <button
                type="button"
                disabled={disabled}
                aria-label="语音回答这题"
                onClick={() => onVoiceAnswer(field)}
                className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-[var(--color-duo-blue-mist)] text-lg text-[var(--color-duo-blue-ink)] disabled:opacity-50"
              >
                
              </button>
            )}
            <button
              type="button"
              disabled={disabled || !draftText.trim()}
              onClick={submitCustom}
              className="inline-flex min-h-[44px] shrink-0 items-center rounded-full bg-[var(--color-duo-green)] px-3.5 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-40"
            >
              确认
            </button>
          </div>
        )}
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
            aria-pressed={selected === o}
            onClick={() => {
              setSelected(o);
              onAnswer(answerText(field, o));
            }}
            className={`${chipBtn} ${selected === o ? "bg-[var(--color-duo-blue-mist)] font-bold" : ""}`}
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
          disabled={disabled}
          className="w-20 rounded-xl border border-[var(--color-duo-swan)] px-2 py-2 text-center text-base disabled:opacity-50"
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
          title={num <= 0 ? "先填一个大于 0 的数字" : undefined}
          onClick={() => onAnswer(answerText(field, kind === "stage_ratio" ? `${num}%` : String(num)))}
          className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-blue)] px-4 py-1.5 text-sm font-medium text-white shadow-sm transition hover:brightness-105 disabled:opacity-50"
        >
          确认
        </button>
        {kind === "stage_ratio" && (
          <span className="text-xs text-[var(--color-duo-hare)]">分期合计以右侧草案为准（须 100%）</span>
        )}
        {num <= 0 && !disabled && (
          <span className="w-full text-xs text-red-600">先填一个大于 0 的数字，再点确认</span>
        )}
      </div>
    );
  }

  // text 与一切回落形态：卡内真实输入框（回车提交），不再渲染假提示文字。
  const submitText = () => {
    const t = draftText.trim();
    if (!t || disabled) return;
    onAnswer(answerText(field, t));
    setDraftText("");
  };
  return (
    <div className="mt-2 flex items-center gap-1.5" data-widget="text">
      <input
        value={draftText}
        disabled={disabled}
        onChange={(e) => setDraftText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) submitText();
        }}
        placeholder="在这里直接回答这题，回车发送"
        aria-label={field.question}
        className="min-h-[44px] min-w-0 flex-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)] disabled:opacity-50"
      />
      {onVoiceAnswer && (
        <button
          type="button"
          disabled={disabled}
          aria-label="语音回答这题"
          title="按住说话回答这题"
          onClick={() => onVoiceAnswer(field)}
          className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full bg-[var(--color-duo-blue-mist)] text-lg text-[var(--color-duo-blue-ink)] disabled:opacity-50"
        >
          
        </button>
      )}
      <button
        type="button"
        disabled={disabled || !draftText.trim()}
        onClick={submitText}
        className="inline-flex min-h-[44px] shrink-0 items-center rounded-full bg-[var(--color-duo-green)] px-3.5 text-sm font-bold text-neutral-900 shadow-sm disabled:opacity-40"
      >
        回答
      </button>
    </div>
  );
}
