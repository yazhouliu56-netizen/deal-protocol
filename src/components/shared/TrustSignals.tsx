"use client";

/**
 * 批18 共享信任信号渲染（名片弹窗 + /u 公开页同源）：
 * 作品画廊（统一灯箱）、三维口碑条（仅已生效批次快照）、冷启动替代信任条（评价未满5时）。
 */
import { useState } from "react";
import { BadgeCheck, ShieldCheck, Wrench } from "lucide-react";
import { LightboxShell } from "@/components/shared/ModalShell";

export interface PortfolioItemView {
  url: string;
  caption: string;
}

export function PortfolioGallery({ items, testIdPrefix = "portfolio" }: { items: PortfolioItemView[]; testIdPrefix?: string }) {
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  if (items.length === 0) return null;
  return (
    <div data-testid={`${testIdPrefix}-gallery`}>
      <ul className="flex flex-wrap gap-2">
        {items.map((it, i) => (
          <li key={`${testIdPrefix}-${i}-${it.url.slice(0, 24)}`}>
            <button type="button" onClick={() => setLightboxUrl(it.url)} aria-label={`查看作品案例 ${i + 1}`} data-testid={`${testIdPrefix}-thumb-${i}`}>
              {/* eslint-disable-next-line @next/next/no-img-element -- 作品缩略图 */}
              <img src={it.url} alt={it.caption || "作品案例"} className="h-20 w-20 rounded-xl border border-[var(--color-duo-swan)] object-cover" />
            </button>
            {it.caption && <span className="mt-1 block max-w-[80px] truncate text-[11px] text-[var(--color-duo-wolf)]">{it.caption}</span>}
          </li>
        ))}
      </ul>
      <LightboxShell open={!!lightboxUrl} onClose={() => setLightboxUrl(null)} label="作品案例大图" testId="portfolio-lightbox">
        {lightboxUrl && (
          // eslint-disable-next-line @next/next/no-img-element -- 作品大图 dataURL
          <img src={lightboxUrl} alt="作品案例大图" className="max-h-[88dvh] max-w-full rounded-2xl object-contain shadow-2xl" />
        )}
      </LightboxShell>
    </div>
  );
}

const DIM_LABELS: Array<[string, string]> = [
  ["punctuality", "守时守约"],
  ["professionalism", "专业技能"],
  ["cleanliness", "规范整洁"],
];

export function ReviewDimsBars({
  dims,
  testId = "review-dims",
}: {
  dims: { punctuality: number | null; professionalism: number | null; cleanliness: number | null };
  testId?: string;
}) {
  const rows = DIM_LABELS.map(([key, label]) => ({ key, label, value: dims[key as keyof typeof dims] })).filter(
    (r) => r.value != null,
  );
  if (rows.length === 0) return null;
  return (
    <div data-testid={testId} className="space-y-1.5">
      <p className="text-xs font-bold text-[var(--color-duo-wolf)]">三维口碑（批次汇总）</p>
      {rows.map((r) => (
        <div key={r.key} className="flex items-center gap-2 text-xs text-[var(--color-duo-wolf)]">
          <span className="w-14 shrink-0">{r.label}</span>
          <span className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--color-duo-polar)]" aria-hidden="true">
            <span className="block h-full rounded-full bg-[var(--color-duo-blue)]" style={{ width: `${Math.min(100, (Number(r.value) / 5) * 100)}%` }} />
          </span>
          <span className="font-bold text-[var(--color-duo-eel)]">{r.value} / 5</span>
        </div>
      ))}
    </div>
  );
}

export function ColdStartStrip({
  verifiedLabel,
  certCount,
  completionRate,
  warrantyRate,
  warrantyTotal,
  gearCount,
}: {
  verifiedLabel: string;
  certCount: number;
  completionRate: number;
  warrantyRate: number | null;
  warrantyTotal: number;
  gearCount: number;
}) {
  return (
    <div className="rounded-2xl bg-[var(--color-duo-blue-mist)] p-3" data-testid="cold-start-strip">
      <p className="flex items-center gap-1.5 text-xs font-bold text-[var(--color-duo-blue-ink)]">
        <ShieldCheck className="size-4" aria-hidden="true" /> 新人信任信号（评价满 5 单后展示口碑墙）
      </p>
      <ol className="mt-1.5 space-y-0.5 text-xs leading-5 text-[var(--color-duo-eel)]">
        <li className="flex items-center gap-1.5">
          <BadgeCheck className="size-3.5 shrink-0" aria-hidden="true" /> {verifiedLabel}
          {certCount > 0 && <span>· 已审核资质 {certCount} 项</span>}
        </li>
        <li>接单完成率 {completionRate}%</li>
        {warrantyTotal > 0 && warrantyRate != null && <li>🛡️ 质保履约 {warrantyRate}%（{warrantyTotal} 单定案）</li>}
        {gearCount > 0 && (
          <li className="flex items-center gap-1.5">
            <Wrench className="size-3.5 shrink-0" aria-hidden="true" /> 自带装备 {gearCount} 项（见下方清单）
          </li>
        )}
      </ol>
    </div>
  );
}
