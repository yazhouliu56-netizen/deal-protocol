"use client";
/**
 * 长期委托房间（第 3 切片）：创建周期委托（16 标准类目）、列表管理（立即发起/暂停恢复/删除），
 * 下方只读分区展示平台既有 recurring_plans（已签约自动续约计划），零重复建单。
 * 到期只生成提案卡，绝不自动发单；未登录清晰提示登录后启用。
 */
import { useCallback, useEffect, useState } from "react";
import { CalendarClock, Pause, Play, Rocket, Star, Trash2 } from "lucide-react";
import { CANONICAL_CATEGORIES } from "@/base/order/canonical-categories";
import type { ConciergeGoalLite, RecurringPlanLite } from "@/lib/concierge/types";
const TRANSITION = "all 300ms cubic-bezier(0.16, 1, 0.3, 1)" as const;
const CADENCE_OPTIONS: Array<{ value: ConciergeGoalLite["cadence"]; label: string }> = [
  { value: "weekly", label: "每周" },
  { value: "biweekly", label: "每两周" },
  { value: "monthly", label: "每月" },
  { value: "quarterly", label: "每季" },
];
const WEEKDAY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "", label: "不指定星期" },
  { value: "1", label: "周一" },
  { value: "2", label: "周二" },
  { value: "3", label: "周三" },
  { value: "4", label: "周四" },
  { value: "5", label: "周五" },
  { value: "6", label: "周六" },
  { value: "0", label: "周日" },
];
const SLOT_OPTIONS = ["上午", "中午", "下午", "晚上", "早上"] as const;
const FREQ_LABEL: Record<string, string> = { weekly: "每周", biweekly: "每两周", monthly: "每月" };
export interface GoalPrefill {
  title?: string;
  category?: string;
  cadence?: ConciergeGoalLite["cadence"];
  budgetYuan?: number | null;
  preferredWeekday?: number | null;
  preferredTimeSlot?: string;
}
export interface ConciergeGoalsPanelProps {
  userId: string | null;
  sessionLoading?: boolean;
  prefill?: GoalPrefill | null;
  onTriggered?: () => void;
}
function countdownText(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const days = Math.ceil((t - Date.now()) / 86_400_000);
  if (days < 0) return "已到日子，待备提案";
  if (days === 0) return "就是今天";
  return `${days} 天后`;
}
const inputCls =
  "min-h-[44px] w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 py-2 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]";
export default function ConciergeGoalsPanel({ userId, sessionLoading = false, prefill, onTriggered }: ConciergeGoalsPanelProps) {
  const [goals, setGoals] = useState<ConciergeGoalLite[]>([]);
  const [recurringPlans, setRecurringPlans] = useState<RecurringPlanLite[]>([]);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<string>(CANONICAL_CATEGORIES[1]?.id ?? "");
  const [cadence, setCadence] = useState<ConciergeGoalLite["cadence"]>("weekly");
  const [weekday, setWeekday] = useState("");
  const [slot, setSlot] = useState<string>("上午");
  const [budget, setBudget] = useState("");
  const [preferFixed, setPreferFixed] = useState(true);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState("");
  // 预填同步：渲染期按官方模式识别外部输入变化并调整本地表单状态（避免 effect 内 setState）。
  const [lastPrefill, setLastPrefill] = useState<GoalPrefill | null | undefined>(undefined);
  if (prefill !== lastPrefill) {
    setLastPrefill(prefill);
    if (prefill) {
      if (prefill.title) setTitle(prefill.title);
      if (prefill.category) {
        const hit = CANONICAL_CATEGORIES.find((c) => c.id === prefill.category || c.name === prefill.category);
        setCategory(hit?.id ?? prefill.category);
      }
      if (prefill.cadence) setCadence(prefill.cadence);
      if (prefill.budgetYuan) setBudget(String(prefill.budgetYuan));
      if (prefill.preferredWeekday != null) setWeekday(String(prefill.preferredWeekday));
      if (prefill.preferredTimeSlot) setSlot(prefill.preferredTimeSlot);
    }
  }
  const load = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    try {
      const res = await fetch("/api/concierge/goals", { cache: "no-store" });
      const j = (await res.json().catch(() => null)) as { goals?: ConciergeGoalLite[]; recurringPlans?: RecurringPlanLite[] } | null;
      if (j?.goals) setGoals(j.goals);
      if (j?.recurringPlans) setRecurringPlans(j.recurringPlans);
    } catch {
      /* 拉取失败保留上次内容 */
    } finally {
      setLoading(false);
    }
  }, [userId]);
  useEffect(() => {
    if (!userId) return;
    const t = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(t);
  }, [load, userId]);
  const createGoal = async () => {
    if (creating) return;
    if (!title.trim()) {
      setFeedback("先给这条长期委托起个标题，我好认得它。");
      return;
    }
    setCreating(true);
    setFeedback("");
    try {
      const res = await fetch("/api/concierge/goals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          category,
          cadence,
          preferredWeekday: weekday === "" ? null : Number(weekday),
          preferredTimeSlot: slot,
          budgetYuan: budget.trim() ? Number(budget) : null,
          preferFixedProvider: preferFixed,
        }),
      });
      const j = (await res.json().catch(() => ({}))) as { reason?: string; error?: string };
      if (!res.ok) {
        setFeedback(`没建好：${j.reason || j.error || "请稍后再试"}`);
        return;
      }
      setFeedback("已建好，到日子我会提前备提案请您确认。");
      setTitle("");
      void load();
    } catch {
      setFeedback("网络不太顺畅，没建好，请稍后再试。");
    } finally {
      setCreating(false);
    }
  };
  const act = async (goal: ConciergeGoalLite, action: "pause" | "resume" | "trigger_now" | "delete") => {
    if (busyId) return;
    setBusyId(goal.id);
    setFeedback("");
    try {
      if (action === "delete") {
        const res = await fetch("/api/concierge/goals", {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: goal.id }),
        });
        if (!res.ok) throw new Error("delete");
        setGoals((prev) => prev.filter((g) => g.id !== goal.id));
        return;
      }
      const res = await fetch("/api/concierge/goals", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: goal.id, action }),
      });
      const j = (await res.json().catch(() => ({}))) as { reason?: string; error?: string; goal?: ConciergeGoalLite };
      if (!res.ok) {
        setFeedback(`没办成：${j.reason || j.error || "请稍后再试"}`);
        return;
      }
      if (action === "trigger_now") {
        onTriggered?.();
        return;
      }
      if (j.goal) setGoals((prev) => prev.map((g) => (g.id === goal.id ? (j.goal as ConciergeGoalLite) : g)));
      else void load();
    } catch {
      setFeedback("网络不太顺畅，请稍后再试。");
    } finally {
      setBusyId("");
    }
  };
  return (
    <section data-testid="concierge-goals-panel" className="space-y-3 rounded-3xl border border-[var(--color-duo-swan)] bg-white p-4" aria-label="长期委托">
      <h2 className="flex items-center gap-1.5 text-base font-black text-[var(--color-duo-eel)]">
        <CalendarClock className="size-5 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
        长期委托
      </h2>
      <p className="text-xs leading-relaxed text-[var(--color-duo-wolf)]">
        把常办的事交给日子提醒：到日子我按老习惯备好提案，您点确认才发起，绝不会擅自发单。
      </p>
      {sessionLoading ? (
        <p className="text-sm text-[var(--color-duo-wolf)]">正在确认登录状态</p>
      ) : !userId ? (
        <div className="space-y-3 rounded-2xl bg-[var(--color-duo-polar)] p-3">
          <p className="text-sm leading-relaxed text-[var(--color-duo-eel)]">登录后就能建长期委托，我会跨设备记着您的老习惯，到日子主动备提案。</p>
          <button
            type="button"
            data-testid="concierge-goals-login"
            onClick={() => window.location.assign(`/?auth=open&next=${encodeURIComponent("/concierge")}`)}
            className="inline-flex min-h-[44px] items-center justify-center rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-bold text-[var(--color-duo-eel)]"
            style={{ transition: TRANSITION }}
          >
            登录后启用长期委托
          </button>
        </div>
      ) : (
        <>
          <div className="space-y-2.5 rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-3">
            <p className="text-sm font-black text-[var(--color-duo-eel)]">新建一条长期委托</p>
            <label className="block text-xs font-bold text-[var(--color-duo-wolf)]">
              标题
              <input data-testid="concierge-goal-title-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：每周精致保洁" className={`${inputCls} mt-1`} />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-xs font-bold text-[var(--color-duo-wolf)]">
                品类
                <select data-testid="concierge-goal-category-select" value={category} onChange={(e) => setCategory(e.target.value)} className={`${inputCls} mt-1`}>
                  {CANONICAL_CATEGORIES.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-bold text-[var(--color-duo-wolf)]">
                周期
                <select data-testid="concierge-goal-cadence-select" value={cadence} onChange={(e) => setCadence(e.target.value as ConciergeGoalLite["cadence"])} className={`${inputCls} mt-1`}>
                  {CADENCE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-bold text-[var(--color-duo-wolf)]">
                星期
                <select value={weekday} onChange={(e) => setWeekday(e.target.value)} className={`${inputCls} mt-1`}>
                  {WEEKDAY_OPTIONS.map((o) => (
                    <option key={o.label} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-bold text-[var(--color-duo-wolf)]">
                时段
                <select value={slot} onChange={(e) => setSlot(e.target.value)} className={`${inputCls} mt-1`}>
                  {SLOT_OPTIONS.map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </label>
            </div>
            <label className="block text-xs font-bold text-[var(--color-duo-wolf)]">
              参考预算（元，可不填）
              <input data-testid="concierge-goal-budget-input" value={budget} onChange={(e) => setBudget(e.target.value.replace(/[^\d]/g, ""))} inputMode="numeric" placeholder="例如 300" className={`${inputCls} mt-1`} />
            </label>
            <button
              type="button"
              data-testid="concierge-goal-prefer-fixed"
              aria-pressed={preferFixed}
              onClick={() => setPreferFixed((v) => !v)}
              className={`inline-flex min-h-[36px] items-center gap-1 rounded-full border px-3 text-xs font-bold ${preferFixed ? "border-[var(--color-duo-green)] bg-[var(--color-duo-green-light)] text-[var(--color-duo-green-ink)]" : "border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"}`}
              style={{ transition: TRANSITION }}
            >
              <Star className="size-3.5" aria-hidden="true" />
              优先匹配家庭固定熟人 · {preferFixed ? "开" : "关"}
            </button>
            <button
              type="button"
              data-testid="concierge-goal-create-btn"
              disabled={creating}
              onClick={() => void createGoal()}
              className="inline-flex min-h-[44px] w-full items-center justify-center rounded-2xl bg-[var(--color-duo-green)] px-4 text-sm font-black text-[var(--color-duo-eel)] disabled:opacity-40"
              style={{ transition: TRANSITION }}
            >
              {creating ? "正在建好" : "建好这条长期委托"}
            </button>
            {feedback && <p className="text-sm text-[var(--color-duo-wolf)]" role="status">{feedback}</p>}
          </div>
          {loading && goals.length === 0 ? (
            <p className="text-sm text-[var(--color-duo-wolf)]">正在读取您的长期委托</p>
          ) : goals.length === 0 ? (
            <p className="text-sm leading-relaxed text-[var(--color-duo-wolf)]">还没有长期委托。上面建一条，或者在主线说一句“每周帮我保洁”，我来帮您一键设好。</p>
          ) : (
            <ul className="space-y-2.5">
              {goals.map((g) => (
                <li key={g.id} data-testid="concierge-goal-item" className="rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-3">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="text-base font-black text-[var(--color-duo-eel)]">{g.title}</span>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${g.status === "active" ? "bg-[var(--color-duo-green-light)] text-[var(--color-duo-green-ink)]" : "bg-white text-[var(--color-duo-wolf)]"}`}>
                      {g.status === "active" ? "进行中" : "已暂停"}
                    </span>
                  </p>
                  <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
                    {g.categoryName} · {CADENCE_OPTIONS.find((o) => o.value === g.cadence)?.label ?? g.cadence}
                    {g.preferredWeekday != null ? ` · ${["周日", "周一", "周二", "周三", "周四", "周五", "周六"][g.preferredWeekday]}${g.preferredTimeSlot}` : ` · ${g.preferredTimeSlot}`}
                    {g.budgetYuan ? ` · 预算 ¥${g.budgetYuan}` : ""}
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--color-duo-hare)]">下一次 {countdownText(g.nextRunAt)}{g.nextRunAt ? `（${new Date(g.nextRunAt).toLocaleString()}）` : ""}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      type="button"
                      data-testid="concierge-goal-trigger-btn"
                      disabled={busyId === g.id}
                      onClick={() => void act(g, "trigger_now")}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl bg-[var(--color-duo-green)] px-3.5 text-sm font-bold text-[var(--color-duo-eel)] disabled:opacity-40"
                      style={{ transition: TRANSITION }}
                    >
                      <Rocket className="size-4" aria-hidden="true" />
                      立即按此发起一次
                    </button>
                    <button
                      type="button"
                      data-testid="concierge-goal-pause-btn"
                      disabled={busyId === g.id}
                      onClick={() => void act(g, g.status === "active" ? "pause" : "resume")}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)] disabled:opacity-40"
                      style={{ transition: TRANSITION }}
                    >
                      {g.status === "active" ? <Pause className="size-4" aria-hidden="true" /> : <Play className="size-4" aria-hidden="true" />}
                      {g.status === "active" ? "暂停" : "恢复"}
                    </button>
                    <button
                      type="button"
                      data-testid="concierge-goal-delete-btn"
                      disabled={busyId === g.id}
                      onClick={() => void act(g, "delete")}
                      aria-label={`删除长期委托${g.title}`}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-orange-ink)] disabled:opacity-40"
                      style={{ transition: TRANSITION }}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                      删除
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="space-y-2">
            <h3 className="text-sm font-black text-[var(--color-duo-eel)]">已签约的自动续约计划</h3>
            {recurringPlans.length === 0 ? (
              <p className="text-sm text-[var(--color-duo-wolf)]">暂无已签约的自动续约计划。上面的长期委托不会自动发单，每期都要您点头确认。</p>
            ) : (
              <ul className="space-y-2">
                {recurringPlans.map((r) => (
                  <li key={r.id} data-testid="concierge-recurring-item" className="rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2.5 text-sm">
                    <p className="font-bold text-[var(--color-duo-eel)]">{r.title}</p>
                    <p className="mt-0.5 text-[var(--color-duo-wolf)]">
                      {r.category} · {FREQ_LABEL[r.frequency] ?? r.frequency} · 第 {r.completedCycles}/{r.totalCycles} 期
                      {r.amountPerCycle > 0 ? ` · 每期 ¥${r.amountPerCycle}` : ""}
                      {r.nextRunAt ? ` · 下一次 ${countdownText(r.nextRunAt)}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
