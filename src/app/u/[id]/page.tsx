import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BadgeCheck, ShieldCheck, Star } from "lucide-react";
import { getServiceClient } from "@/lib/supabase-client";
import { loadPublicTrustProfile } from "@/lib/trust/public-profile";
import { withTimeout } from "@/lib/with-timeout";
import PublicShell from "@/components/shared/PublicShell";
import AvatarPreset from "@/components/shared/AvatarPreset";
import ShareQrPoster from "@/components/shared/ShareQrPoster";
import { ColdStartStrip, PortfolioGallery, ReviewDimsBars } from "@/components/shared/TrustSignals";

/**
 * 批14 免登录公开脱敏名片页（/u/[id]）：服务端白名单 DTO（与登录态名片同源），
 * 零 PII（无手机号/真名/证件/地址/余额）；动态 metadata 供社交转发卡片展示；
 * 分享链接带 ?ref=<本人id> 邀请归因（注册时安全落 referrer_id）。
 */
export const dynamic = "force-dynamic";

async function loadDto(id: string) {
  try {
    // 第6刀：公开页查库 2s 硬超时——DB 慢查/断连时快速降级 null（页面走 notFound，不白屏悬挂）
    return await withTimeout(loadPublicTrustProfile(getServiceClient(), id), 2000, "public-trust-timeout");
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const dto = await loadDto(id);
  if (!dto) return { title: "用户主页" };
  const title = `${dto.displayName} 的公开信任名片`;
  const description = `OTO 平台认证用户：信用分 ${dto.creditScore} · 服务完成 ${dto.completedAsProvider} 单 · 完成率 ${dto.completionRate}%${dto.verified ? " · 实名已核验" : ""}`;
  return {
    title,
    description,
    openGraph: { title, description, type: "profile" },
    twitter: { card: "summary", title, description },
  };
}

export default async function PublicTrustPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const dto = await loadDto(id);
  if (!dto) notFound();

  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? "http";
  const origin = `${proto}://${host}`;
  const shareUrl = `${origin}/u/${id}?ref=${id}`;
  const goodPct = dto.subjectiveGoodRate != null ? `${Math.round(dto.subjectiveGoodRate * 100)}%` : null;

  const stats = [
    { value: String(dto.creditScore), label: "信用分" },
    { value: String(dto.totalOrders), label: "累计订单" },
    { value: `${dto.completionRate}%`, label: "完成率" },
  ];

  return (
    <PublicShell maxWidth="max-w-xl" testId="public-trust-page">
      <header className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6 shadow-sm">
        <div className="flex items-start gap-4">
          <AvatarPreset preset={dto.avatarPreset} label={dto.displayName} size={64} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-2xl font-black text-[var(--color-duo-eel)]">{dto.displayName}</h1>
            <p className="mt-0.5 text-sm text-[var(--color-duo-wolf)]">加入平台 {dto.memberDays} 天</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-black ${dto.verified ? "bg-[var(--color-duo-green)]/20 text-[var(--color-duo-green-ink)]" : "bg-[var(--color-duo-polar)] text-[var(--color-duo-wolf)]"}`}>
                <ShieldCheck className="size-3.5" aria-hidden="true" />
                {dto.verified ? "实名已核验" : "未实名核验"}
              </span>
              {dto.skillBadges.map((b) => (
                <span key={b} className="inline-flex items-center gap-1 rounded-full bg-[var(--color-duo-blue-mist)] px-2.5 py-1 text-xs font-bold text-[var(--color-duo-blue-ink)]">
                  <BadgeCheck className="size-3.5" aria-hidden="true" />
                  {b}
                </span>
              ))}
              {dto.softTags.map((t) => (
                <span key={t} data-testid="public-soft-tag" className="inline-flex items-center gap-1 rounded-full bg-[var(--color-duo-green)]/20 px-2.5 py-1 text-xs font-bold text-[var(--color-duo-green-ink)]">
                  {t}
                </span>
              ))}
              {dto.badge && (
                <span data-testid="public-badge" className="inline-flex items-center gap-1 rounded-full bg-amber-400 px-3 py-1 text-xs font-black text-neutral-900">
                  <ShieldCheck className="size-3.5" aria-hidden="true" />
                  {dto.badge.label}
                </span>
              )}
            </div>
          </div>
        </div>
        {dto.bio && (
          <p className="mt-4 rounded-xl bg-[var(--color-duo-polar)] px-3 py-2 text-sm leading-6 text-[var(--color-duo-eel)]">{dto.bio}</p>
        )}
        <div className="mt-4 grid grid-cols-3 gap-2 text-center">
          {stats.map((s) => (
            <div key={s.label} className="rounded-2xl border border-[var(--color-duo-swan)] px-2 py-3">
              <p className="text-2xl font-black text-[var(--color-duo-eel)]">{s.value}</p>
              <p className="mt-0.5 text-xs text-[var(--color-duo-wolf)]">{s.label}</p>
            </div>
          ))}
        </div>
        <div className="mt-4 space-y-1.5 text-base leading-7 text-[var(--color-duo-eel)]">
          <p>作为服务方完成 <b>{dto.completedAsProvider}</b> 单 · 作为下单人完成 <b>{dto.completedAsCustomer}</b> 单</p>
          <p className="flex flex-wrap items-center gap-1">
            <Star className="size-4 text-amber-500" aria-hidden="true" />
            历史评分 <b>{dto.reviewCount > 0 ? `${dto.avgRating} / 5` : "暂无"}</b>
            {dto.reviewCount > 0 && <span className="text-[var(--color-duo-wolf)]">（{dto.reviewCount} 条评价）</span>}
            {goodPct && <span className="text-[var(--color-duo-wolf)]"> · 好评勾选率 {goodPct}</span>}
          </p>
          <p className="text-xs text-[var(--color-duo-wolf)]">{dto.verifiedLabel} · 争议败诉 {dto.disputeLosses} 次</p>
          {dto.warranty && dto.warranty.total > 0 && (
            <p className="text-xs font-bold text-[var(--color-duo-eel)]" data-testid="public-warranty-rate">
              质保服务 {dto.warranty.rate}%（{dto.warranty.fulfilled}/{dto.warranty.total}）
            </p>
          )}
          <ReviewDimsBars dims={dto.reviewDims} testId="public-review-dims" />
          {(dto.gearList ?? []).length > 0 && (
            <div data-testid="public-gear-list">
              <p className="text-xs font-bold text-[var(--color-duo-wolf)]">自带装备</p>
              <p className="mt-1 flex flex-wrap gap-1.5">
                {(dto.gearList ?? []).map((g, gi) => (
                  <span key={`gear-${gi}-${g}`} className="rounded-full bg-[var(--color-duo-blue-mist)] px-2.5 py-0.5 text-xs font-medium text-[var(--color-duo-blue-ink)]">
                    {g}
                  </span>
                ))}
              </p>
            </div>
          )}
          {(dto.portfolioItems ?? []).length > 0 && (
            <div>
              <p className="text-xs font-bold text-[var(--color-duo-wolf)]">过往作品</p>
              <div className="mt-1.5">
                <PortfolioGallery items={dto.portfolioItems ?? []} testIdPrefix="public-portfolio" />
              </div>
            </div>
          )}
          {dto.coldStart && (
            <ColdStartStrip
              verifiedLabel={dto.verifiedLabel}
              certCount={dto.skillBadges.length}
              completionRate={dto.completionRate}
              warrantyRate={dto.warranty?.rate ?? null}
              warrantyTotal={dto.warranty?.total ?? 0}
              gearCount={(dto.gearList ?? []).length}
            />
          )}
        </div>
        {dto.creditHighlights.length > 0 && (
          <div className="mt-4">
            <h2 className="text-sm font-bold text-[var(--color-duo-eel)]">近期信用正向记录</h2>
            <ul className="mt-1.5 space-y-1 text-xs leading-5 text-[var(--color-duo-wolf)]">
              {dto.creditHighlights.map((hl, i) => (
                <li key={i}>
                  <span className="font-bold text-[var(--color-duo-green-ink)]">+{hl.delta}</span> {hl.reason ?? "服务加分"}
                </li>
              ))}
            </ul>
          </div>
        )}
      </header>

      <section className="mt-4 rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6 shadow-sm">
        <h2 className="text-sm font-bold text-[var(--color-duo-eel)]">历史评价（匿名展示）</h2>
        {dto.details.length === 0 ? (
          <p className="mt-1.5 text-xs leading-5 text-[var(--color-duo-wolf)]">
            评价明细将在样本充足并过揭晓期后匿名展示；当前以聚合评分为准。
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {dto.details.map((r, i) => (
              <li key={i} className="rounded-xl bg-[var(--color-duo-polar)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-eel)]">
                <span className="font-bold">{r.alias}</span>
                <span className="text-[var(--color-duo-wolf)]"> · {r.when}</span>
                {r.rating != null && <span className="ml-1 font-bold text-amber-600">{"★".repeat(Math.max(0, Math.min(5, r.rating)))}</span>}
                {r.comment && <span className="block">{r.comment}</span>}
                {r.revieweeReply && (
                  <span className="mt-1 block rounded-lg bg-white px-2 py-1 text-[var(--color-duo-wolf)]">
                    本人回复：{r.revieweeReply}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <ShareQrPoster
          url={shareUrl}
          title="接单名片海报"
          subtitle="把这张名片分享给朋友，扫码即可查看公开信用与评价（不含联系方式）。"
          testId="public-share-qr-btn"
        />
        <Link
          href="/?auth=open"
          className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm active:scale-[0.98]"
        >
          登录 / 注册，去发布需求
        </Link>
      </div>
      <p className="mt-3 text-xs leading-4 text-[var(--color-duo-wolf)]">
        本页只展示平台公开服务信息（昵称、信用、单数、匿名评价），不含任何联系方式与证件信息。
      </p>
    </PublicShell>
  );
}
