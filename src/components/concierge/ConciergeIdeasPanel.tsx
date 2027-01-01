"use client";

/**
 * 主动灵感房间（第 3 切片）：服务端按家庭档案/近期已结算/安心简报动态生成的灵感卡。
 * 【让小肥肥马上办】带建议草稿回主线亮委托审批卡；【设为长期委托】带品类预算去长期委托页签。
 * 游客走 starter 跨品类灵感，登录用户走个性化聚合（GET /api/concierge/ideas）。
 */
import { useCallback, useEffect, useState } from "react";
import { Lightbulb, Repeat, Sparkles } from "lucide-react";
import type { ConciergeIdea } from "@/lib/concierge/types";

const TRANSITION = "all 300ms cubic-bezier(0.16, 1, 0.3, 1)" as const;

export interface ConciergeIdeasPanelProps {
  userId: string | null;
  sessionLoading?: boolean;
  onUseIdea: (idea: ConciergeIdea) => void;
  onCreateGoal: (idea: ConciergeIdea) => void;
}

export default function ConciergeIdeasPanel({ userId, sessionLoading = false, onUseIdea, onCreateGoal }: ConciergeIdeasPanelProps) {
  const [ideas, setIdeas] = useState<ConciergeIdea[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/concierge/ideas", { cache: "no-store" });
      const j = (await res.json().catch(() => null)) as { ideas?: ConciergeIdea[] } | null;
      if (j?.ideas) setIdeas(j.ideas);
    } catch {
      /* 拉取失败保留空态，下次切页签重试 */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(t);
  }, [load, userId]);

  return (
    <section data-testid="concierge-ideas-panel" className="rounded-3xl border border-[var(--color-duo-swan)] bg-white p-4" aria-label="主动灵感">
      <h2 className="flex items-center gap-1.5 text-base font-black text-[var(--color-duo-eel)]">
        <Sparkles className="size-5 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
        主动灵感
      </h2>
      <p className="mt-1 text-xs leading-relaxed text-[var(--color-duo-wolf)]">
        我按您家的习惯、最近的服务和安心简报，主动备了几件顺手的小事。看中哪件，点【让小肥肥马上办】就回主线出委托卡。
      </p>

      {sessionLoading || (loading && ideas.length === 0) ? (
        <p className="mt-3 text-sm text-[var(--color-duo-wolf)]">正在为您备灵感</p>
      ) : ideas.length === 0 ? (
        <p className="mt-3 text-sm leading-relaxed text-[var(--color-duo-wolf)]">灵感还没备好，去主线说说想办的事，我顺手帮您记下来，下次给您备更贴合的建议。</p>
      ) : (
        <ul className="mt-3 grid gap-2.5 sm:grid-cols-2">
          {ideas.map((idea) => (
            <li
              key={idea.id}
              data-testid="concierge-idea-card"
              className="flex flex-col rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-3"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-duo-blue-ink)]">
                  <Lightbulb className="size-3" aria-hidden="true" />
                  {idea.sourceTag}
                </span>
                {idea.estimatedRange && (
                  <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-[var(--color-duo-wolf)]">
                    参考 ¥{idea.estimatedRange.minYuan}~¥{idea.estimatedRange.maxYuan}
                  </span>
                )}
              </div>
              <p className="mt-2 text-base font-black leading-snug text-[var(--color-duo-eel)]">{idea.title}</p>
              <p className="mt-1 flex-1 text-sm leading-relaxed text-[var(--color-duo-wolf)]">{idea.reason}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="concierge-idea-use"
                  onClick={() => onUseIdea(idea)}
                  className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-2xl bg-[var(--color-duo-green)] px-3.5 text-sm font-black text-[var(--color-duo-eel)]"
                  style={{ transition: TRANSITION }}
                >
                  让小肥肥马上办
                </button>
                {idea.canCreateGoal && (
                  <button
                    type="button"
                    data-testid="concierge-idea-goal"
                    onClick={() => onCreateGoal(idea)}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)]"
                    style={{ transition: TRANSITION }}
                  >
                    <Repeat className="size-4" aria-hidden="true" />
                    设为长期委托
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
