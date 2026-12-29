"use client";

/**
 * 批14 服务方【我的接单档期】未来 7 天视图：聚合已平台暂存/待确认合同约定时间块、
 * 周期契约下一期预定时间与个人免打扰时段，帮助师傅一眼看清忙闲、避免档期撞车。
 */
import { useEffect, useState } from "react";
import { CalendarDays, MoonStar, Repeat } from "lucide-react";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import { buildWeekSchedule, timeLabelOf, type ScheduleBlock } from "@/lib/schedule/week";
import { formatYuan } from "@/lib/format";

export default function ScheduleWeek({ userId }: { userId: string }) {
  const [blocks, setBlocks] = useState<ScheduleBlock[]>([]);
  const [quietHours, setQuietHours] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const sb = getBrowserSupabase();
        if (sb) {
          const { data: contracts } = await sb
            .from("contracts")
            .select("id, fund_status, amount, terms")
            .eq("provider_id", userId)
            .in("fund_status", ["HELD", "PENDING_HELD", "SATISFACTION_HELD"])
            .limit(100);
          const list: ScheduleBlock[] = [];
          for (const c of (contracts ?? []) as Array<{ id: string; amount?: number | null; terms?: string | null }>) {
            let terms: Record<string, unknown> = {};
            try {
              terms = c.terms ? (JSON.parse(c.terms) as Record<string, unknown>) : {};
            } catch {
              terms = {};
            }
            const startsAt = typeof terms.startsAt === "string" ? terms.startsAt : null;
            if (!startsAt) continue;
            list.push({
              id: `contract-${c.id}`,
              title: typeof terms.title === "string" && terms.title ? String(terms.title) : "平台暂存合同服务",
              startsAt,
              kind: "contract",
              amountYuan: Number(c.amount ?? 0) || null,
            });
          }
          if (!cancelled) setBlocks(list);
        }
        const rr = await fetch("/api/recurring").then((r) => r.json()).catch(() => null) as {
          plans?: Array<{ id: string; title: string; status: string; next_run_at: string | null; amount_per_cycle?: number | null }>;
        } | null;
        const recBlocks: ScheduleBlock[] = ((rr?.plans ?? [])
          .filter((p) => p.status === "active" && p.next_run_at)
          .map((p) => ({
            id: `recurring-${p.id}`,
            title: `${p.title}（周期下一期）`,
            startsAt: String(p.next_run_at),
            kind: "recurring" as const,
            amountYuan: p.amount_per_cycle ?? null,
          })));
        if (!cancelled && recBlocks.length > 0) setBlocks((prev) => [...prev, ...recBlocks]);
        const pr = await fetch("/api/profile").then((r) => r.json()).catch(() => null) as {
          user?: { quiet_hours?: string | null };
        } | null;
        if (!cancelled) setQuietHours(pr?.user?.quiet_hours ?? null);
      } catch {
        /* 档期读取失败保持空态 */
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const days = buildWeekSchedule(blocks, new Date());

  return (
    <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="schedule-week-view">
      <div className="flex flex-wrap items-center gap-2">
        <CalendarDays className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />
        <h2 className="text-lg font-bold text-[var(--color-duo-eel)]">我的接单档期（未来 7 天）</h2>
      </div>
      <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
        已平台暂存合同的约定时间与周期契约下一期都汇总在这里，接单前先看一眼忙闲，避免档期撞车。
      </p>
      {quietHours && (
        <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-[var(--color-duo-blue-mist)] px-3 py-1 text-xs font-bold text-[var(--color-duo-blue-ink)]" data-testid="schedule-quiet-hours">
          <MoonStar className="size-3.5" aria-hidden="true" />
          免打扰时段 {quietHours}（雷达在此期间不推单）
        </p>
      )}
      {!loaded ? (
        <p className="mt-4 text-sm text-[var(--color-duo-wolf)]">正在整理你的档期…</p>
      ) : (
        <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
          {days.map((d, i) => (
            <div key={d.dateKey} className="rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-polar)] p-3" data-testid={`schedule-day-${i}`}>
              <p className="text-xs font-bold text-[var(--color-duo-eel)]">{d.label}</p>
              {d.blocks.length === 0 ? (
                <p className="mt-2 text-xs text-[var(--color-duo-hare)]">暂无安排</p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {d.blocks.map((b) => (
                    <li key={b.id} className="rounded-xl bg-white px-2 py-1.5 text-xs leading-5 text-[var(--color-duo-eel)] shadow-sm" data-testid="schedule-block">
                      <span className="font-bold text-[var(--color-duo-blue-ink)]">{timeLabelOf(new Date(b.startsAt))}</span>{" "}
                      {b.kind === "recurring" && <Repeat className="mr-0.5 inline size-3.5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />}
                      {b.title}
                      {b.amountYuan != null && <span className="block text-[var(--color-duo-wolf)]">{formatYuan(b.amountYuan)}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
