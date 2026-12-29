"use client";

/**
 * UI 第 3 刀：接单大厅顶部「本周质量绩效冲刺」窄条（仅服务者大厅挂载）。
 * 受 platform_config.features.perfIncentiveEntry 门控（含 __otoE2E__ 全开夹具）；
 * 数据复用钱包同一接口 GET /api/feedback/week-summary，模块级缓存保证每次进入大厅最多请求一次
 * （该接口服务端带扫描动作，切换筛选/分页不重复触发）。testid 独立于钱包绩效卡。
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { Trophy } from "lucide-react";
import { usePlatformFeatures } from "./usePlatformFeatures";

interface HallWeekSummary {
  perf?: { expectedRatePct: number; myPerfectCount: number };
}

let cachedSummary: HallWeekSummary | null = null;
let inflightSummary: Promise<HallWeekSummary | null> | null = null;

function loadWeekSummaryOnce(): Promise<HallWeekSummary | null> {
  if (cachedSummary) return Promise.resolve(cachedSummary);
  inflightSummary ??= (async () => {
    try {
      const r = await fetch("/api/feedback/week-summary");
      cachedSummary = r.ok ? ((await r.json().catch(() => null)) as HallWeekSummary | null) : null;
    } catch {
      cachedSummary = null;
    } finally {
      inflightSummary = null;
    }
    return cachedSummary;
  })();
  return inflightSummary;
}

export default function HallPerfSprintStrip() {
  const features = usePlatformFeatures();
  const enabled = features.perfIncentiveEntry;
  const [summary, setSummary] = useState<HallWeekSummary | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void loadWeekSummaryOnce().then((j) => { if (alive && j) setSummary(j); });
    return () => { alive = false; };
  }, [enabled]);
  if (!enabled || !summary?.perf) return null;
  const { expectedRatePct, myPerfectCount } = summary.perf;
  return (
    <section data-testid="hall-perf-sprint-strip" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-blue-mist)] px-3.5 py-2.5">
      <span className="inline-flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]">
        <Trophy className="size-4 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />本周质量绩效冲刺
      </span>
      <span className="h-2 w-28 overflow-hidden rounded-full bg-white" aria-hidden="true">
        <span className="block h-full rounded-full bg-[var(--color-duo-green)] transition-all" style={{ width: `${Math.min(100, Math.max(0, expectedRatePct))}%` }} />
      </span>
      <span className="text-xs text-[var(--color-duo-wolf)]">
        本周完美单 <b className="text-[var(--color-duo-eel)]">{myPerfectCount}</b> 单 · 当前预期加奖率 <b data-testid="hall-perf-sprint-rate" className="text-[var(--color-duo-eel)]">{expectedRatePct}%</b>
      </span>
      <Link href="/workspace/wallet" className="ml-auto inline-flex min-h-[36px] items-center rounded-full bg-white px-3 text-xs font-bold text-[var(--color-duo-blue-ink)] shadow-sm hover:border-[var(--color-duo-blue)]">
        看完整绩效与匿名榜
      </Link>
    </section>
  );
}
