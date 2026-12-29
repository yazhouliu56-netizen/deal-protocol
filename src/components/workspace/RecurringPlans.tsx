"use client";

import { useCallback, useEffect, useState } from "react";
import { useSession } from "@/components/SessionProvider";
import ConfirmDialog from "./ConfirmDialog";
import { CalendarDays } from "lucide-react";

interface RecurringPlan {
  id: string;
  title: string;
  category: string;
  frequency: string;
  total_cycles: number;
  completed_cycles: number;
  amount_per_cycle: number;
  next_run_at: string | null;
  status: string;
  last_contract_id: string | null;
}

const FREQ_LABEL: Record<string, string> = { weekly: "每周", biweekly: "每两周", monthly: "每月" };
const STATUS_LABEL: Record<string, string> = { active: "进行中", paused: "已暂停", cancelled: "已终止", completed: "已完成全部期数" };

/** 批12 我的周期契约：展示剩余期数与下期时间，支持生成下期/暂停/恢复/终止后续周期。 */
export default function RecurringPlans() {
  const { user } = useSession();
  const [plans, setPlans] = useState<RecurringPlan[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [msg, setMsg] = useState("");
  const [confirmPlan, setConfirmPlan] = useState<RecurringPlan | null>(null);
  const [busyId, setBusyId] = useState("");

  const load = useCallback(async () => {
    if (!user?.id) return; // 游客不发带登录态请求（避免 401 噪声污染页面错误守卫）
    try {
      const r = await fetch("/api/recurring");
      const j = (await r.json().catch(() => null)) as { plans?: RecurringPlan[] } | null;
      if (r.ok) setPlans(j?.plans ?? []);
    } catch {
      /* 列表加载失败静默（区块保持空态） */
    } finally {
      setLoaded(true);
    }
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch("/api/recurring");
        const j = (await r.json().catch(() => null)) as { plans?: RecurringPlan[] } | null;
        if (!cancelled && r.ok) setPlans(j?.plans ?? []);
      } catch {
        /* 列表加载失败静默（区块保持空态） */
      }
      if (!cancelled) setLoaded(true);
    })();
    return () => { cancelled = true; };
  }, [user?.id]);

  const act = async (plan: RecurringPlan, action: "generate" | "pause" | "resume" | "cancel") => {
    setBusyId(plan.id);
    setMsg("");
    try {
      const r = await fetch(`/api/recurring/${plan.id}/action`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const j = (await r.json().catch(() => null)) as { error?: string } | null;
      if (!r.ok) {
        setMsg(j?.error || "操作失败，请稍后重试");
        return;
      }
      setMsg(action === "generate" ? "下期合同已生成，请在订单列表确认付款到平台暂存。" : "周期计划已更新。");
      await load();
    } catch {
      setMsg("操作失败，请检查网络后重试");
    } finally {
      setBusyId("");
    }
  };

  if (!user?.id) return null;
  if (loaded && plans.length === 0) return null;

  const btnCls = "inline-flex min-h-[44px] items-center rounded-full px-3.5 text-xs font-bold shadow-sm disabled:opacity-50";

  return (
    <section className="mt-6 rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="recurring-plans-section">
      <h2 className="flex items-center gap-1.5 text-lg font-bold text-[var(--color-duo-eel)]"><CalendarDays className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />我的周期契约</h2>
      <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">按次付款到平台暂存、不捆绑巨款：每期结算后自动生成下一期合同，确认付款到平台暂存后服务；随时可暂停或终止后续周期。</p>
      {msg && <p className="mt-2 text-sm text-[var(--color-duo-blue-ink)]" role="status">{msg}</p>}
      <div className="mt-3 space-y-3">
        {plans.map((p) => (
          <div key={p.id} className="rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] px-4 py-3" data-testid="recurring-plan-card">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-[var(--color-duo-eel)]">{p.title}</span>
              <span className="rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[11px] font-bold text-[var(--color-duo-blue-ink)]">
                {FREQ_LABEL[p.frequency] ?? p.frequency} · 已完成 {p.completed_cycles}/{p.total_cycles} 期
              </span>
              <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-bold text-[var(--color-duo-wolf)]">{STATUS_LABEL[p.status] ?? p.status}</span>
            </div>
            <p className="mt-1 text-xs leading-5 text-[var(--color-duo-wolf)]">
              每期 ¥{Number(p.amount_per_cycle).toFixed(2)}
              {p.status === "active" && p.next_run_at ? ` · 下期约 ${new Date(p.next_run_at).toLocaleDateString("zh-CN")}` : ""}
              {p.status === "active" ? " · 剩余别忘了确认下一期平台暂存" : ""}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {p.status === "active" && (
                <>
                  <button type="button" data-testid="recurring-generate" disabled={busyId === p.id} onClick={() => void act(p, "generate")} className={`${btnCls} bg-[var(--color-duo-green)] text-neutral-900`}>
                    生成下期
                  </button>
                  <button type="button" data-testid="recurring-pause" disabled={busyId === p.id} onClick={() => void act(p, "pause")} className={`${btnCls} bg-white text-[var(--color-duo-blue-ink)]`}>
                    暂停
                  </button>
                </>
              )}
              {p.status === "paused" && (
                <button type="button" data-testid="recurring-resume" disabled={busyId === p.id} onClick={() => void act(p, "resume")} className={`${btnCls} bg-[var(--color-duo-green)] text-neutral-900`}>
                  恢复
                </button>
              )}
              {(p.status === "active" || p.status === "paused") && (
                <button type="button" data-testid="recurring-cancel" disabled={busyId === p.id} onClick={() => setConfirmPlan(p)} className={`${btnCls} bg-white text-red-600`}>
                  终止后续周期
                </button>
              )}
              {p.last_contract_id && (
                <a href={`/workspace/contracts/${p.last_contract_id}`} className={`${btnCls} bg-[var(--color-duo-blue-mist)] text-[var(--color-duo-blue-ink)]`}>
                  查看当期合同
                </a>
              )}
            </div>
          </div>
        ))}
      </div>
      <ConfirmDialog
        open={confirmPlan !== null}
        title="终止后续周期？"
        confirmLabel="确认终止"
        danger
        busy={busyId !== ""}
        onCancel={() => setConfirmPlan(null)}
        onConfirm={() => {
          const p = confirmPlan;
          setConfirmPlan(null);
          if (p) void act(p, "cancel");
        }}
        body={<p className="text-sm leading-6 text-[var(--color-duo-eel)]">终止后不再自动生成新一期合同，已生成的当期合同不受影响。确定要终止「{confirmPlan?.title}」的后续周期吗？</p>}
      />
    </section>
  );
}
