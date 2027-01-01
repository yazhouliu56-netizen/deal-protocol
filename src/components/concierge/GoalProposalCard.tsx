"use client";

/**
 * 长期委托双卡（第 3 切片）：
 * - goal_save_suggestion：对话里识别到周期意图时一键保存为长期委托（登录后落 concierge_goals）；
 * - goal_due_proposal：到期巡检备好的提案，【按老样子发起委托】交回主线委托审批卡确认、【跳过本期】顺延一期。
 * 本卡绝不直接发单或扣款：发起必须经主线 DemandApprovalCard 的既有确认链。
 */
import { useState } from "react";
import { CalendarClock, Check, SkipForward } from "lucide-react";
import type { GoalDueProposalPayload, GoalSaveSuggestionPayload } from "@/lib/concierge/types";

const TRANSITION = "all 300ms cubic-bezier(0.16, 1, 0.3, 1)" as const;

const CADENCE_LABEL: Record<string, string> = {
  weekly: "每周",
  biweekly: "每两周",
  monthly: "每月",
  quarterly: "每季",
};

function formatRunAt(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export interface GoalProposalCardProps {
  goalSaveSuggestion?: GoalSaveSuggestionPayload | null;
  goalDueProposal?: GoalDueProposalPayload | null;
  loggedIn?: boolean;
  onRequireLogin?: () => void;
  onPublishNow?: (payload: GoalDueProposalPayload) => void;
}

export default function GoalProposalCard({
  goalSaveSuggestion,
  goalDueProposal,
  loggedIn = false,
  onRequireLogin,
  onPublishNow,
}: GoalProposalCardProps) {
  const [busy, setBusy] = useState(false);
  const [doneText, setDoneText] = useState("");

  const saveGoal = async () => {
    if (!goalSaveSuggestion || busy) return;
    if (!loggedIn) {
      onRequireLogin?.();
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/concierge/goals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: goalSaveSuggestion.title,
          category: goalSaveSuggestion.category,
          cadence: goalSaveSuggestion.cadence,
          preferredWeekday: goalSaveSuggestion.preferredWeekday,
          preferredTimeSlot: goalSaveSuggestion.preferredTimeSlot,
          budgetYuan: goalSaveSuggestion.budgetYuan,
          preferFixedProvider: true,
        }),
      });
      const j = (await res.json().catch(() => ({}))) as { reason?: string; error?: string };
      setDoneText(res.ok ? "已设为长期委托，到日子我会提前备好提案请您确认。" : `没存成：${j.reason || j.error || "请稍后再试"}`);
    } catch {
      setDoneText("网络不太顺畅，没存成，请稍后再试。");
    } finally {
      setBusy(false);
    }
  };

  const skipCycle = async () => {
    if (!goalDueProposal || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/concierge/goals", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: goalDueProposal.goalId, action: "skip_cycle" }),
      });
      const j = (await res.json().catch(() => ({}))) as { reason?: string; error?: string };
      setDoneText(res.ok ? "本期先跳过啦，下一期到日子我再备好提案。" : `没跳成：${j.reason || j.error || "请稍后再试"}`);
    } catch {
      setDoneText("网络不太顺畅，没跳成，请稍后再试。");
    } finally {
      setBusy(false);
    }
  };

  if (goalSaveSuggestion && !goalDueProposal) {
    return (
      <section
        data-testid="concierge-goal-save-card"
        className="w-full max-w-[560px] rounded-3xl border-2 border-[var(--color-duo-green)] bg-white p-3 shadow-sm sm:ml-11"
        aria-label="长期委托保存建议卡"
      >
        <p className="flex items-center gap-1.5 text-base font-black text-[var(--color-duo-eel)]">
          <CalendarClock className="size-5 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
          这件事，要不要设成长期委托？
        </p>
        <p className="mt-1 text-sm leading-relaxed text-[var(--color-duo-wolf)]">
          按「{goalSaveSuggestion.title}」{CADENCE_LABEL[goalSaveSuggestion.cadence] ?? ""}办下去，我到日子提前备好提案请您确认，不会擅自发单。
        </p>
        {doneText ? (
          <p className="mt-2 flex items-center gap-1.5 rounded-2xl bg-[var(--color-duo-green-light)] px-3 py-2 text-sm font-bold text-[var(--color-duo-green-ink)]" data-testid="concierge-goal-save-done">
            <Check className="size-4" aria-hidden="true" />
            {doneText}
          </p>
        ) : (
          <button
            type="button"
            data-testid="concierge-goal-save-btn"
            disabled={busy}
            onClick={() => void saveGoal()}
            className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-black text-[var(--color-duo-eel)] disabled:opacity-40"
            style={{ transition: TRANSITION }}
          >
            {busy ? "正在保存" : loggedIn ? "设为长期委托" : "登录后设为长期委托"}
          </button>
        )}
      </section>
    );
  }

  if (!goalDueProposal) return null;
  const p = goalDueProposal;
  const price = p.priceSuggestion;
  return (
    <section
      data-testid="concierge-goal-due-card"
      className="w-full max-w-[560px] rounded-3xl border-2 border-[var(--color-duo-green)] bg-white p-3 shadow-sm sm:ml-11"
      aria-label="长期委托到期提案卡"
    >
      <p className="flex items-center gap-1.5 text-base font-black text-[var(--color-duo-eel)]">
        <CalendarClock className="size-5 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
        长期委托到日子了，提案已备好
      </p>
      <p className="mt-1 text-sm leading-relaxed text-[var(--color-duo-wolf)]">
        「{p.title}」· {CADENCE_LABEL[p.cadence] ?? ""} · 本期 {formatRunAt(p.nextRunAt)}
      </p>
      <dl className="mt-2 space-y-1.5 rounded-2xl bg-[var(--color-duo-polar)] p-3 text-sm">
        <div className="flex gap-2">
          <dt className="w-16 shrink-0 font-bold text-[var(--color-duo-wolf)]">品类</dt>
          <dd className="min-w-0 flex-1 font-bold text-[var(--color-duo-eel)]">{p.categoryName}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="w-16 shrink-0 font-bold text-[var(--color-duo-wolf)]">老习惯</dt>
          <dd className="min-w-0 flex-1 text-[var(--color-duo-eel)]">
            {[p.draft.time, p.draft.area, p.draft.note].filter(Boolean).join(" · ") || "按上次习惯"}
          </dd>
        </div>
        <div className="flex gap-2">
          <dt className="w-16 shrink-0 font-bold text-[var(--color-duo-wolf)]">参考价</dt>
          <dd className="min-w-0 flex-1 text-[var(--color-duo-eel)]">
            {p.budgetYuan ? `预算 ¥${p.budgetYuan}` : price ? `约 ¥${price.minYuan}~¥${price.maxYuan}` : "以委托卡确认为准"}
          </dd>
        </div>
      </dl>
      {doneText ? (
        <p className="mt-3 flex items-center gap-1.5 rounded-2xl bg-[var(--color-duo-green-light)] px-3 py-2 text-sm font-bold text-[var(--color-duo-green-ink)]" data-testid="concierge-goal-due-done">
          <Check className="size-4" aria-hidden="true" />
          {doneText}
        </p>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="concierge-goal-publish-btn"
            disabled={busy}
            onClick={() => {
              onPublishNow?.(p);
              setDoneText("提案已送到主线委托卡，核对没问题再点发起就行。");
            }}
            className="min-h-[44px] flex-1 rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-black text-[var(--color-duo-eel)] disabled:opacity-40"
            style={{ transition: TRANSITION }}
          >
            按老样子发起委托
          </button>
          <button
            type="button"
            data-testid="concierge-goal-skip-btn"
            disabled={busy}
            onClick={() => void skipCycle()}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)] disabled:opacity-40"
            style={{ transition: TRANSITION }}
          >
            <SkipForward className="size-4" aria-hidden="true" />
            跳过本期
          </button>
        </div>
      )}
    </section>
  );
}
