import Link from "next/link";
import { ArrowRight, CalendarClock, ShieldCheck, Sparkles } from "lucide-react";
import type { PublicSharedSpaceSnapshot } from "@/base/concierge/space-projector";

/**
 * 协办空间公开视图（第 4 切片，服务端渲染）：只消费 space-projector 白名单快照，
 * 绝不展示 UUID、门牌、联系方式或证件信息；开关关闭的模块由投影层置 null 后此处不渲染。
 */
export default function PublicSharedSpaceView({ snapshot }: { snapshot: PublicSharedSpaceSnapshot }) {
  const stats = snapshot.impactStats;
  const statItems = stats
    ? [
        { value: `${stats.settledCount} 单`, label: "已结案委托" },
        { value: `约 ${stats.estimatedHoursSaved} 小时`, label: "预计省下的时光" },
        { value: `${stats.safetyChecksVerifiedCount} 次`, label: "安全核验守护" },
        { value: `${stats.activeGoalsCount} 条`, label: "长期委托在跑" },
        { value: `${stats.householdRulesCount} 条`, label: "家庭记忆生效" },
      ]
    : [];

  return (
    <div className="space-y-4" data-testid="public-shared-space-view">
      <header className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6 shadow-sm">
        <p className="flex items-center gap-1.5 text-xs font-bold text-[var(--color-duo-green-ink)]">
          <Sparkles className="size-4" aria-hidden="true" />
          {snapshot.butlerName}管家 · 家庭生活协办空间
        </p>
        <h1 className="mt-2 text-2xl font-black leading-snug text-[var(--color-duo-eel)]">{snapshot.title}</h1>
        <p className="mt-2 text-sm leading-relaxed text-[var(--color-duo-wolf)]">
          最近的服务安排、长期委托与省心小事，都被{ snapshot.butlerName }整理在这里。看一眼就安心，不用反复追问。
        </p>
        {snapshot.isHouseholdMember && (
          <Link
            href="/concierge"
            data-testid="public-space-back"
            className="mt-4 inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-[var(--color-duo-eel)]"
          >
            您是这个家庭的成员，回到管家工作台
            <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        )}
      </header>

      {stats && (
        <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6 shadow-sm" data-testid="public-space-stats" aria-label="省心战绩名片">
          <h2 className="flex items-center gap-1.5 text-base font-black text-[var(--color-duo-eel)]">
            <ShieldCheck className="size-5 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
            省心战绩名片
          </h2>
          <div className="mt-4 grid grid-cols-2 gap-2 text-center sm:grid-cols-3">
            {statItems.map((s) => (
              <div key={s.label} className="rounded-2xl border border-[var(--color-duo-swan)] px-2 py-3">
                <p className="text-xl font-black text-[var(--color-duo-eel)]">{s.value}</p>
                <p className="mt-0.5 text-xs text-[var(--color-duo-wolf)]">{s.label}</p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs leading-relaxed text-[var(--color-duo-hare)]">以上数字来自真实已结案委托与进行中安排的保守估算，不含任何联系方式与证件信息。</p>
        </section>
      )}

      {snapshot.scheduleItems && (
        <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6 shadow-sm" aria-label="近期服务安排">
          <h2 className="text-base font-black text-[var(--color-duo-eel)]">近期服务安排</h2>
          {snapshot.scheduleItems.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">近期还没有进行中的安排，有新进展会更新在这里。</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {snapshot.scheduleItems.map((item, idx) => (
                <li key={`${item.title}-${idx}`} className="rounded-xl bg-[var(--color-duo-polar)] px-3 py-2.5 text-sm">
                  <p className="font-bold text-[var(--color-duo-eel)]">
                    {item.title}
                    <span className="ml-2 text-xs font-bold text-[var(--color-duo-green-ink)]">{item.statusLabel}</span>
                  </p>
                  <p className="mt-0.5 text-xs leading-relaxed text-[var(--color-duo-wolf)]">
                    {item.categoryName} · 服务者 {item.providerLabel}
                    {item.dateLabel ? ` · ${item.dateLabel}` : ""}
                  </p>
                  {item.badges.length > 0 && (
                    <p className="mt-1.5 flex flex-wrap gap-1.5">
                      {item.badges.map((b) => (
                        <span key={b} className="inline-flex items-center gap-1 rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[10px] font-bold text-[var(--color-duo-blue-ink)]">
                          <ShieldCheck className="size-3" aria-hidden="true" />
                          {b}
                        </span>
                      ))}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {snapshot.upcomingGoals && snapshot.upcomingGoals.length > 0 && (
        <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6 shadow-sm" aria-label="长期委托安排">
          <h2 className="flex items-center gap-1.5 text-base font-black text-[var(--color-duo-eel)]">
            <CalendarClock className="size-5 text-[var(--color-duo-green-dark)]" aria-hidden="true" />
            长期委托安排
          </h2>
          <ul className="mt-3 space-y-2">
            {snapshot.upcomingGoals.map((g, idx) => (
              <li key={`${g.title}-${idx}`} className="flex flex-wrap items-baseline gap-x-2 rounded-xl bg-[var(--color-duo-polar)] px-3 py-2.5 text-sm">
                <span className="font-bold text-[var(--color-duo-eel)]">{g.title}</span>
                <span className="text-xs text-[var(--color-duo-wolf)]">{g.categoryName}</span>
                {g.dateLabel && <span className="text-xs font-bold text-[var(--color-duo-green-ink)]">下一次 {g.dateLabel}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Link
          href="/concierge"
          data-testid="public-space-claim"
          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-[var(--color-duo-eel)] shadow-sm"
        >
          一键领同款小肥肥管家
          <ArrowRight className="size-4" aria-hidden="true" />
        </Link>
        <Link
          href="/workspace/family"
          data-testid="public-space-join"
          className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-bold text-[var(--color-duo-blue-ink)]"
        >
          已收到家庭邀请码？登录后加入家庭组
        </Link>
      </div>
      <p className="text-xs leading-4 text-[var(--color-duo-wolf)]">
        本页只展示经脱敏的公开安排、真实计数与安全徽章，不含任何联系方式、证件信息与具体地址。
      </p>
    </div>
  );
}
