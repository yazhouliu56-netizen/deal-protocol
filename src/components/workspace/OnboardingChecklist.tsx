"use client";

/**
 * 批14 新手 10 秒微迎宾清单：未完成「实名 + 发单/技能 + 熟人」的新用户展示优雅可收起卡片；
 * 全部完成自动收拢为一条轻提示；手动关闭后本地记住不再打扰。老用户（测试账号）恒收拢，不挡考卷。
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, ChevronRight, Sparkles, X } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import { allOnboardingDone, computeOnboardingSteps, type OnboardingState } from "@/lib/onboarding";

const DISMISS_KEY = "oto:onboarding-dismissed";

export default function OnboardingChecklist({ userId }: { userId: string }) {
  const [state, setState] = useState<OnboardingState | null>(null);
  const [dismissed, setDismissed] = useState(false);
  // 22A：默认收拢为轻巧胶囊「新手引导 X/3」，点击展开清单，避免首屏强占半屏。
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      try {
        if (localStorage.getItem(DISMISS_KEY) === "1") setDismissed(true);
      } catch {
        /* 存储不可用保持展示 */
      }
    });
    void (async () => {
      try {
        const sb = getBrowserSupabase();
        if (!sb) return;
        const [{ data: profile }, { data: demandRows }, { data: contractRows }, { data: favRows }] = await Promise.all([
          sb.from("profiles").select("verification_status, skills, skills_gate").eq("id", userId).maybeSingle(),
          sb.from("demands").select("id").eq("demander_id", userId).limit(1),
          sb.from("contracts").select("id").or(`customer_id.eq.${userId},provider_id.eq.${userId}`).limit(1),
          sb.from("favorite_providers").select("id").eq("user_id", userId).limit(1),
        ]);
        if (cancelled) return;
        const p = (profile ?? {}) as { verification_status?: string | null; skills?: unknown; skills_gate?: string | null };
        const skills = Array.isArray(p.skills) ? (p.skills as string[]) : [];
        setState({
          verified: p.verification_status === "approved",
          hasDemand: (demandRows ?? []).length > 0,
          hasContract: (contractRows ?? []).length > 0,
          hasSkill: skills.length > 0 || p.skills_gate === "OPEN",
          hasFavorite: (favRows ?? []).length > 0,
        });
      } catch {
        /* 清单加载失败不打扰主工作台 */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  if (dismissed || !state) return null;
  const steps = computeOnboardingSteps(state);

  if (allOnboardingDone(steps)) {
    return (
      <section className="flex items-center gap-2 rounded-2xl border border-[var(--color-duo-green)]/40 bg-[var(--color-duo-green)]/5 px-4 py-2.5 text-sm text-[var(--color-duo-green-ink)]" data-testid="onboarding-done-bar" role="status">
        <Check className="size-4 shrink-0" aria-hidden="true" />
        <span>快速上手已完成，安心发单接单吧。</span>
      </section>
    );
  }

  if (!expanded) {
    const doneCount = steps.filter((s) => s.done).length;
    return (
      <div className="flex justify-end">
        <button
          type="button"
          data-testid="onboarding-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded(true)}
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-xs font-bold text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
        >
          <Sparkles className="size-4" aria-hidden="true" />
          新手引导 {doneCount}/{steps.length}
        </button>
      </div>
    );
  }

  return (
    <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="onboarding-checklist">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />
          <h2 className="text-base font-bold text-[var(--color-duo-eel)]">3 步快速上手</h2>
        </div>
        <button
          type="button"
          aria-label="收起新手清单"
          data-testid="onboarding-dismiss"
          onClick={() => {
            setDismissed(true);
            try {
              localStorage.setItem(DISMISS_KEY, "1");
            } catch {
              /* 存储不可用仅本次隐藏 */
            }
          }}
          className="inline-flex min-h-[36px] min-w-[36px] items-center justify-center rounded-full text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)]"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
      <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">跟着清单走完这三步，就能发单、接单和找老熟人了。</p>
      <ol className="mt-3 space-y-2">
        {steps.map((s, i) => (
          <li key={s.key} className="flex items-center gap-3 rounded-xl bg-[var(--color-duo-polar)] px-3 py-2.5">
            <span
              className={`inline-flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-black ${s.done ? "bg-[var(--color-duo-green)] text-neutral-900" : "bg-white text-[var(--color-duo-blue-ink)]"}`}
              aria-hidden="true"
            >
              {s.done ? <Check className="size-4" /> : i + 1}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold text-[var(--color-duo-eel)]">{s.label}</span>
              <span className="block text-xs leading-5 text-[var(--color-duo-wolf)]">{s.desc}</span>
            </span>
            {!s.done && (
              <Link href={s.href} className="inline-flex shrink-0 items-center gap-0.5 text-sm font-bold text-[var(--color-duo-blue-ink)]">
                去完成
                <ChevronRight className="size-4" aria-hidden="true" />
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
