"use client";

/**
 * 服务者软口碑状态条（双边匹配第 3 切片）：大厅顶部展示本人平台软标签与响应可靠度；
 * 无画像新手温和提示积累口碑，读取失败静默不渲染（不阻断大厅）。
 */
import { useEffect, useState } from "react";

interface OwnSoftProfile {
  softTags: string[];
  aiSummary: string | null;
  responseReliability: number;
  wave1SentCount: number;
  wave1MatchedCount: number;
  wave1DeclinedCount: number;
  refreshedAt: string | null;
}

export default function ProviderSoftProfileStrip() {
  const [data, setData] = useState<OwnSoftProfile | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch("/api/provider/soft-profile");
        const j = (await r.json().catch(() => null)) as OwnSoftProfile | null;
        if (!cancelled && r.ok && j) setData(j);
      } catch {
        /* 状态条读取失败静默 */
      }
    })();
    return () => { cancelled = true; };
  }, []);

  if (!data) return null;
  const hasTags = data.softTags.length > 0;

  return (
    <div
      className="mt-3 flex flex-wrap items-center gap-1.5 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 py-2 shadow-sm"
      data-testid="provider-soft-profile-strip"
    >
      <span className="text-xs font-black text-[var(--color-duo-eel)]">我的软口碑</span>
      {hasTags ? (
        <>
          {data.softTags.slice(0, 4).map((t) => (
            <span key={t} className="rounded-full border border-[var(--color-duo-green)] px-2 py-0.5 text-[11px] font-bold text-[var(--color-duo-green-ink)]">
              {t}
            </span>
          ))}
          {data.refreshedAt && (
            <span className="ml-auto text-xs font-bold text-[var(--color-duo-wolf)]">
              响应可靠度 {Math.round(data.responseReliability * 100)}%
            </span>
          )}
        </>
      ) : (
        <span className="text-xs text-[var(--color-duo-wolf)]">多完成几笔并保持守时沟通，系统会自动提炼您的专属口碑徽章</span>
      )}
    </div>
  );
}
