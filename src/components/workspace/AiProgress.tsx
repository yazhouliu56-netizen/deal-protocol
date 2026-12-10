"use client";

import { useEffect, useState } from "react";

/**
 * AI 等待仪式感进度卡（4B）：按已等待时长推进步骤（纯展示，不承诺精确进度）。
 * 步骤文案由调用方注入（接单生成协议 / 技能预审各一套）。
 */
export default function AiProgressCard({
  steps,
  estimateText = "预计 3~5 秒，请勿重复点击",
}: {
  steps: string[];
  estimateText?: string;
}) {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    const t0 = Date.now();
    const t = setInterval(() => setElapsedMs(Date.now() - t0), 250);
    return () => clearInterval(t);
  }, []);

  const activeIndex =
    elapsedMs < 900 ? 0 : elapsedMs < 2600 ? Math.min(1, steps.length - 1) : steps.length - 1;

  return (
    <div className="rounded-3xl border border-[var(--color-duo-blue)]/40 bg-[var(--color-duo-blue-mist)] p-4" data-testid="ai-progress">
      <ol className="space-y-2 text-sm">
        {steps.map((s, i) => {
          const done = i < activeIndex;
          const active = i === activeIndex;
          return (
            <li key={s} className={`flex items-center gap-2 ${done ? "text-[var(--color-duo-blue-ink)]" : active ? "font-medium text-[var(--color-duo-eel)]" : "text-[var(--color-duo-hare)]"}`}>
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                  done
                    ? "bg-[var(--color-duo-green)] text-neutral-900"
                    : active
                      ? "animate-pulse bg-[var(--color-duo-blue)] text-white"
                      : "bg-[var(--color-duo-swan)] text-[var(--color-duo-wolf)]"
                }`}
              >
                {done ? "✓" : i + 1}
              </span>
              <span>{s}</span>
            </li>
          );
        })}
      </ol>
      <p className="mt-3 text-xs text-[var(--color-duo-blue-ink)]">{estimateText}</p>
    </div>
  );
}
