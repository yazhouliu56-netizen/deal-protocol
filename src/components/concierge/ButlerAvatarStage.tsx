"use client";

/**
 * 管家舞台（第 1 切片）：原创内联 SVG「小肥肥」四状态头像 + 一行人话状态条
 * + 渐进式步骤显影 + 房间页签（主线对话/动态简报/家庭记忆）。
 * 色彩只用 Duo 变量，动效统一 0.3s cubic-bezier(0.16,1,0.3,1)（呼吸/打字为循环功能动效）。
 */
import { useState } from "react";
import { Check, ChevronDown, Circle, Loader2, Pencil, RotateCcw, Star } from "lucide-react";
import type { ButlerMood, ConciergeTab } from "@/lib/concierge/types";

export interface ButlerStep {
  label: string;
  state: "done" | "active" | "pending";
}

const TRANSITION = "all 300ms cubic-bezier(0.16, 1, 0.3, 1)" as const;

const TABS: Array<{ key: ConciergeTab; label: string; testId: string }> = [
  { key: "chat", label: "主线对话", testId: "concierge-tab-chat" },
  { key: "ideas", label: "主动灵感", testId: "concierge-tab-ideas" },
  { key: "goals", label: "长期委托", testId: "concierge-tab-goals" },
  { key: "feed", label: "动态简报", testId: "concierge-tab-feed" },
  { key: "spaces", label: "家庭空间", testId: "concierge-tab-spaces" },
];

/** 四状态 SVG：idle 待机呼吸 / listening 倾听 / working 敲小电脑 / ready 就绪手势。 */
export function ButlerAvatarSvg({ mood }: { mood: ButlerMood }) {
  const listening = mood === "listening";
  const working = mood === "working";
  const ready = mood === "ready";
  return (
    <svg
      viewBox="0 0 120 120"
      className="h-full w-full"
      role="img"
      aria-label={
        mood === "working" ? "管家正在忙碌处理" : mood === "ready" ? "管家已准备就绪" : mood === "listening" ? "管家正在倾听" : "管家待机中"
      }
      style={{ transition: TRANSITION }}
    >
      <style>{`
        @keyframes concierge-breathe { 0%,100% { transform: scale(1); } 50% { transform: scale(1.03); } }
        @keyframes concierge-type-dot { 0%,80%,100% { opacity: .25; } 40% { opacity: 1; } }
        .concierge-breathe { animation: concierge-breathe 3s ease-in-out infinite; transform-origin: center; transform-box: fill-box; }
        .concierge-type-dot { animation: concierge-type-dot 1.2s ease-in-out infinite; }
      `}</style>
      <circle cx="60" cy="62" r="54" fill="var(--color-duo-blue-mist)" />
      <g className="concierge-breathe" style={{ transition: TRANSITION }}>
        {/* 身体 */}
        <rect x="34" y="72" width="52" height="34" rx="14" fill="var(--color-duo-green)" />
        {/* 头 */}
        <circle cx="60" cy="52" r="30" fill="var(--color-duo-green-light)" stroke="var(--color-duo-green-dark)" strokeWidth="3" />
        {/* 头顶小揪 */}
        <circle cx="60" cy="21" r="6" fill="var(--color-duo-orange)" />
        {/* 双眼：倾听时弯成弧 */}
        {listening ? (
          <>
            <path d="M42 50 q6 -6 12 0" fill="none" stroke="var(--color-duo-eel)" strokeWidth="3" strokeLinecap="round" />
            <path d="M66 50 q6 -6 12 0" fill="none" stroke="var(--color-duo-eel)" strokeWidth="3" strokeLinecap="round" />
          </>
        ) : (
          <>
            <circle cx="48" cy="50" r="3.5" fill="var(--color-duo-eel)" />
            <circle cx="72" cy="50" r="3.5" fill="var(--color-duo-eel)" />
          </>
        )}
        {/* 腮红 */}
        <circle cx="40" cy="60" r="5" fill="var(--color-duo-orange)" opacity="0.45" />
        <circle cx="80" cy="60" r="5" fill="var(--color-duo-orange)" opacity="0.45" />
        {/* 嘴型四态 */}
        {working ? (
          <path d="M52 64 h16" stroke="var(--color-duo-eel)" strokeWidth="3" strokeLinecap="round" />
        ) : ready ? (
          <path d="M50 62 q10 9 20 0" fill="none" stroke="var(--color-duo-eel)" strokeWidth="3" strokeLinecap="round" />
        ) : listening ? (
          <circle cx="60" cy="64" r="4" fill="var(--color-duo-eel)" />
        ) : (
          <path d="M52 62 q8 7 16 0" fill="none" stroke="var(--color-duo-eel)" strokeWidth="3" strokeLinecap="round" />
        )}
        {/* 倾听声波 */}
        {listening && (
          <g fill="none" stroke="var(--color-duo-blue)" strokeWidth="3" strokeLinecap="round">
            <path d="M88 40 q6 6 0 12" />
            <path d="M94 34 q10 12 0 24" />
          </g>
        )}
        {/* 工作：虚拟小电脑与打字点 */}
        {working && (
          <g>
            <rect x="42" y="78" width="36" height="22" rx="4" fill="var(--color-duo-blue)" />
            <rect x="38" y="100" width="44" height="5" rx="2.5" fill="var(--color-duo-blue-dark)" />
            <circle className="concierge-type-dot" cx="52" cy="89" r="2.4" fill="var(--color-duo-polar)" />
            <circle className="concierge-type-dot" cx="60" cy="89" r="2.4" fill="var(--color-duo-polar)" style={{ animationDelay: "0.2s" }} />
            <circle className="concierge-type-dot" cx="68" cy="89" r="2.4" fill="var(--color-duo-polar)" style={{ animationDelay: "0.4s" }} />
          </g>
        )}
        {/* 就绪：举手手势 + 对勾徽章 */}
        {ready && (
          <g>
            <path d="M84 78 q12 -14 10 -26" fill="none" stroke="var(--color-duo-green-dark)" strokeWidth="6" strokeLinecap="round" />
            <circle cx="94" cy="48" r="4" fill="var(--color-duo-green-light)" stroke="var(--color-duo-green-dark)" strokeWidth="2" />
            <circle cx="96" cy="100" r="11" fill="var(--color-duo-green)" stroke="var(--color-duo-green-dark)" strokeWidth="2" />
            <path d="M90 100 l4 4 7 -8" fill="none" stroke="var(--color-duo-polar)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          </g>
        )}
        {/* 左侧小手（待机/倾听） */}
        {!working && !ready && (
          <path d="M36 84 q-8 4 -6 12" fill="none" stroke="var(--color-duo-green-dark)" strokeWidth="6" strokeLinecap="round" />
        )}
      </g>
    </svg>
  );
}

export interface ButlerAvatarStageProps {
  butlerName: string;
  mood: ButlerMood;
  statusLabel: string;
  steps: ButlerStep[];
  activeTab: ConciergeTab;
  onTabChange: (tab: ConciergeTab) => void;
  onRename: (name: string) => void;
  onResetDraft: () => void;
  /** 第 2 切片：优先匹配家庭固定熟人开关（登录后持久化云端，游客本地保存）。 */
  preferFixedProvider?: boolean;
  onTogglePreferFixed?: () => void;
  /** 第 4 切片：移动端家庭记忆直达（桌面端右侧常驻面板替代页签位，避免顶栏过挤）。 */
  onOpenMemory?: () => void;
  /** 第 5 切片：本轮真实工具查阅项数（步骤按钮据此显影）。 */
  toolTraceCount?: number;
}

export default function ButlerAvatarStage({
  butlerName,
  mood,
  statusLabel,
  steps,
  activeTab,
  onTabChange,
  onRename,
  onResetDraft,
  preferFixedProvider = true,
  onTogglePreferFixed,
  onOpenMemory,
  toolTraceCount = 0,
}: ButlerAvatarStageProps) {
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(butlerName);
  const [stepsOpen, setStepsOpen] = useState(false);

  const openEditor = () => {
    setDraftName(butlerName);
    setEditing(true);
  };

  const commitRename = () => {
    const next = draftName.trim().slice(0, 12);
    if (next) onRename(next);
    setEditing(false);
  };

  return (
    <section
      data-testid="concierge-butler-stage"
      className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-4"
      aria-label="管家状态舞台"
    >
      <div className="flex items-start gap-3 sm:gap-4">
        <button
          type="button"
          onClick={() => (editing ? setEditing(false) : openEditor())}
          aria-label={`管家头像，点击修改管家名字（当前${butlerName}）`}
          className="h-20 w-20 shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-duo-blue)] sm:h-24 sm:w-24"
          style={{ transition: TRANSITION }}
        >
          <ButlerAvatarSvg mood={mood} />
        </button>

        <div className="min-w-0 flex-1">
          {editing ? (
            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="concierge-butler-name" className="sr-only">
                管家名字
              </label>
              <input
                id="concierge-butler-name"
                data-testid="concierge-butler-name-input"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value.slice(0, 12))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitRename();
                  if (e.key === "Escape") setEditing(false);
                }}
                className="min-h-[44px] w-40 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 py-2 text-base font-bold text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
                maxLength={12}
              />
              <button
                type="button"
                data-testid="concierge-butler-name-save"
                onClick={commitRename}
                className="min-h-[44px] rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-bold text-[var(--color-duo-eel)]"
                style={{ transition: TRANSITION }}
              >
                保存名字
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={openEditor}
              data-testid="concierge-butler-name"
              aria-label={`修改管家名字，当前叫${butlerName}`}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl px-1 text-lg font-black text-[var(--color-duo-eel)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-duo-blue)]"
              style={{ transition: TRANSITION }}
            >
              {butlerName}
              <Pencil className="size-4 text-[var(--color-duo-wolf)]" aria-hidden="true" />
            </button>
          )}
          <p data-testid="concierge-status-line" role="status" className="mt-0.5 min-h-6 text-sm text-[var(--color-duo-wolf)]">
            {statusLabel}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="concierge-steps-toggle"
              aria-expanded={stepsOpen}
              onClick={() => setStepsOpen((v) => !v)}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-bold text-[var(--color-duo-blue-ink)]"
              style={{ transition: TRANSITION }}
            >
              {stepsOpen ? "收起步骤" : toolTraceCount > 0 ? `查看步骤（已核查${toolTraceCount}项）` : "查看正在做的步骤"}
              <ChevronDown
                className="size-4"
                aria-hidden="true"
                style={{ transform: stepsOpen ? "rotate(180deg)" : "rotate(0deg)", transition: TRANSITION }}
              />
            </button>
            <button
              type="button"
              data-testid="concierge-reset-draft"
              onClick={onResetDraft}
              className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-[var(--color-duo-swan)] bg-white px-3 text-xs font-bold text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)]"
              style={{ transition: TRANSITION }}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              暂停并重置当前草稿
            </button>
            {onTogglePreferFixed && (
              <button
                type="button"
                data-testid="concierge-prefer-fixed-toggle"
                aria-pressed={preferFixedProvider}
                onClick={onTogglePreferFixed}
                className={`inline-flex min-h-[36px] items-center gap-1 rounded-full border px-3 text-xs font-bold ${
                  preferFixedProvider
                    ? "border-[var(--color-duo-green)] bg-[var(--color-duo-green-light)] text-[var(--color-duo-green-ink)]"
                    : "border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"
                }`}
                style={{ transition: TRANSITION }}
              >
                <Star className="size-3.5" aria-hidden="true" />
                优先匹配家庭固定熟人 · {preferFixedProvider ? "开" : "关"}
              </button>
            )}
          </div>
        </div>
      </div>

      {stepsOpen && (
        <ol data-testid="concierge-steps-list" className="mt-3 grid gap-1.5 rounded-2xl bg-[var(--color-duo-polar)] p-3 sm:grid-cols-2">
          {steps.map((step) => (
            <li key={step.label} className="flex min-h-[28px] items-center gap-2 text-sm">
              {step.state === "done" ? (
                <Check className="size-4 shrink-0 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
              ) : step.state === "active" ? (
                <Loader2 className="size-4 shrink-0 animate-spin text-[var(--color-duo-blue)]" aria-hidden="true" />
              ) : (
                <Circle className="size-4 shrink-0 text-[var(--color-duo-hare)]" aria-hidden="true" />
              )}
              <span className={step.state === "pending" ? "text-[var(--color-duo-hare)]" : "font-bold text-[var(--color-duo-eel)]"}>
                {step.label}
              </span>
            </li>
          ))}
        </ol>
      )}

      <div className="mt-3 flex gap-2 overflow-x-auto pb-0.5" role="tablist" aria-label="管家房间切换">
        {TABS.map((tab) => {
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={tab.testId}
              onClick={() => onTabChange(tab.key)}
              className={`min-h-[44px] shrink-0 whitespace-nowrap rounded-full px-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-duo-blue)] ${
                active
                  ? "bg-[var(--color-duo-green)] font-black text-[var(--color-duo-eel)]"
                  : "border border-[var(--color-duo-swan)] bg-white font-bold text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)]"
              }`}
              style={{ transition: TRANSITION }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      {onOpenMemory && (
        <button
          type="button"
          data-testid="concierge-tab-memory"
          aria-pressed={activeTab === "memory"}
          onClick={onOpenMemory}
          className={`mt-2 min-h-[44px] shrink-0 whitespace-nowrap rounded-full px-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-duo-blue)] lg:hidden ${
            activeTab === "memory"
              ? "bg-[var(--color-duo-blue)] font-black text-white"
              : "border border-[var(--color-duo-swan)] bg-white font-bold text-[var(--color-duo-wolf)]"
          }`}
          style={{ transition: TRANSITION }}
        >
          家庭记忆
        </button>
      )}
    </section>
  );
}
