"use client";

/**
 * 工具查阅轨迹胶囊（第 5 切片）：渲染在有真实工具查阅的气泡下方。
 * 默认一行克制胶囊「已核查 N 项真实记录」，点击平滑展开每项工具的真实查阅摘要。
 * 数据恒来自服务端脱敏轨迹（无 PII/UUID），Duo 配色，零 Emoji。
 */
import { useState } from "react";
import { Check, ChevronDown, SearchCheck } from "lucide-react";
import type { ToolTraceStep } from "@/lib/concierge/types";

const TRANSITION = "all 300ms cubic-bezier(0.16, 1, 0.3, 1)" as const;

export interface ToolTraceBadgeProps {
  trace: ToolTraceStep[];
}

export default function ToolTraceBadge({ trace }: ToolTraceBadgeProps) {
  const [open, setOpen] = useState(false);
  if (!trace.length) return null;
  return (
    <div className="pl-11" data-testid="concierge-tool-trace">
      <button
        type="button"
        data-testid="concierge-tool-trace-toggle"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-[var(--color-duo-blue-mist)] px-3 text-xs font-bold text-[var(--color-duo-blue-ink)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-duo-blue)]"
        style={{ transition: TRANSITION }}
      >
        <SearchCheck className="size-3.5" aria-hidden="true" />
        已核查 {trace.length} 项真实记录
        <ChevronDown
          className="size-3.5"
          aria-hidden="true"
          style={{ transform: open ? "rotate(180deg)" : "rotate(0deg)", transition: TRANSITION }}
        />
      </button>
      {open && (
        <ul className="mt-1.5 max-w-[92%] space-y-1 rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2 sm:max-w-[85%]">
          {trace.map((step, idx) => (
            <li key={`${step.tool}-${idx}`} data-testid="concierge-tool-trace-item" className="flex items-start gap-1.5 text-xs leading-relaxed">
              <Check className="mt-0.5 size-3.5 shrink-0 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
              <span>
                <span className="font-bold text-[var(--color-duo-eel)]">{step.label}</span>
                <span className="text-[var(--color-duo-wolf)]"> · {step.summary}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
