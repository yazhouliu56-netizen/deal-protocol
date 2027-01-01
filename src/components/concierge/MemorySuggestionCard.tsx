"use client";

/**
 * 家庭记忆建议卡（第 3 切片自 ChatStream 内联拆出）：白名单偏好一键存进家庭记忆。
 * 逻辑不变：未登录/无家庭时由父级回调按既有口径处理，卡片只负责呈现与点击。
 */
import { Check, ShieldCheck } from "lucide-react";
import type { MemorySuggestion } from "@/lib/concierge/types";

const TRANSITION = "all 300ms cubic-bezier(0.16, 1, 0.3, 1)" as const;

export interface MemorySuggestionCardProps {
  suggestion: MemorySuggestion;
  saved: boolean;
  feedback?: string;
  onSave: () => void;
}

export default function MemorySuggestionCard({ suggestion, saved, feedback, onSave }: MemorySuggestionCardProps) {
  return (
    <div
      data-testid="concierge-memory-card"
      className="ml-0 w-full max-w-[560px] rounded-2xl border border-[var(--color-duo-blue)] bg-[var(--color-duo-blue-mist)] p-3 sm:ml-11"
    >
      <p className="flex items-center gap-1.5 text-sm font-black text-[var(--color-duo-blue-ink)]">
        <ShieldCheck className="size-4" aria-hidden="true" />
        家庭记忆建议 · {suggestion.label}
      </p>
      <p className="mt-1 whitespace-pre-wrap text-sm text-[var(--color-duo-eel)]">{suggestion.value}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="concierge-memory-save"
          disabled={saved}
          onClick={onSave}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl bg-[var(--color-duo-blue)] px-4 text-sm font-bold text-white disabled:opacity-50"
          style={{ transition: TRANSITION }}
        >
          {saved ? <Check className="size-4" aria-hidden="true" /> : null}
          存进家庭记忆
        </button>
        {feedback && <span className="text-xs text-[var(--color-duo-blue-ink)]">{feedback}</span>}
      </div>
    </div>
  );
}
