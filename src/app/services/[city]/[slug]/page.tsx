import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BadgeCheck, ClipboardCheck, EyeOff, Lock, ShieldCheck, Zap } from "lucide-react";
import { getServiceClient } from "@/lib/supabase-client";
import PublicShell from "@/components/shared/PublicShell";
import {
  loadServiceEntryByAmmoId,
  resolveCity,
  startPriceYuan,
  type ServiceEntry,
} from "@/lib/services/catalog";

/**
 * 批17A 城市×服务价格攻略页（免登录只读）：
 * 护栏——模板未启用、或城市不在种子开放名单且库内无真实需求信号，一律 notFound（防空壳 SEO 页）；
 * 价格仅为模板参考区间，页内明示「以 AI 定制确认价签约 · 合同价即实付价」防承诺穿仓。
 */
export const dynamic = "force-dynamic";

type Params = Promise<{ city: string; slug: string }>;

async function loadPageData(cityParam: string, slug: string): Promise<{ entry: ServiceEntry; cityName: string } | null> {
  try {
    const svc = getServiceClient();
    const [entry, city] = await Promise.all([
      loadServiceEntryByAmmoId(svc, slug),
      resolveCity(svc, cityParam),
    ]);
    if (!entry || !city) return null;
    return { entry, cityName: city.name };
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { city, slug } = await params;
  const data = await loadPageData(city, slug);
  if (!data) {
    return { title: "服务价格攻略 | Deal Protocol" };
  }
  const { entry, cityName } = data;
  const title = `${cityName}${entry.category}价格攻略（参考起价 ¥${startPriceYuan(entry)} 起）| Deal Protocol`;
  const description = `${cityName}${entry.category}透明参考价格：起价 ¥${startPriceYuan(entry)}，推荐参考 ¥${Math.round(entry.base.rec)}。以 AI 定制确认价签约，合同价即实付价，全款付款到平台安全暂存，逐期验收放款。`;
  return {
    title,
    description,
    openGraph: { title, description, type: "website" },
  };
}

export default async function ServiceCityPage({ params }: { params: Params }) {
  const { city, slug } = await params;
  const data = await loadPageData(city, slug);
  if (!data) notFound();
  const { entry, cityName } = data;
  const ctaHref =
    `/?preset=${encodeURIComponent(entry.ammoId)}` +
    `&category=${encodeURIComponent(entry.category)}` +
    `&city=${encodeURIComponent(cityName)}` +
    `&rec=${Math.round(entry.base.rec)}`;

  return (
    <PublicShell maxWidth="max-w-3xl" testId="service-city-page">
      <p className="text-sm font-bold text-[var(--color-duo-blue-ink)]">
        <Link href="/services" className="hover:underline">服务目录</Link>
        <span aria-hidden="true"> / </span>
        {cityName}
      </p>
      <h1 className="mt-1 text-2xl font-black text-[var(--color-duo-eel)]">
        {cityName} · {entry.category}价格攻略
      </h1>

      <section className="mt-6 rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
        <p className="text-sm leading-6 text-[var(--color-duo-wolf)]">参考起价</p>
        <p className="mt-1 text-3xl font-black text-[var(--color-duo-eel)]">
          ¥{startPriceYuan(entry)} <span className="text-base font-bold text-[var(--color-duo-hare)]">起</span>
        </p>
        <p className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]">
          参考区间 ¥{Math.round(entry.base.min)}–¥{Math.round(entry.base.max)} · 推荐参考 ¥{Math.round(entry.base.rec)}
          {entry.settled90d > 0 && <> · 近 90 天真实成交 {entry.settled90d} 单</>}
        </p>
        <p className="mt-2 rounded-xl bg-[var(--color-duo-polar)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-wolf)]">
          以上为参考起价，以 AI 定制确认价签约 · 合同价即实付价，收银台不临时加收。
        </p>
        <a
          href={ctaHref}
          data-testid="service-cta-ai"
          className="mt-4 inline-flex min-h-[48px] w-full items-center justify-center gap-1.5 rounded-full bg-[var(--color-duo-green)] px-5 py-2.5 text-sm font-bold text-neutral-900 shadow-sm transition hover:brightness-105 active:scale-[0.98] sm:w-auto"
        >
          <Zap className="size-4" aria-hidden="true" />
          按此参考方案 AI 定制发单 →
        </a>
      </section>

      {entry.guideQuestions.length > 0 && (
        <section className="mt-4 rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="service-checklist">
          <h2 className="flex items-center gap-2 text-base font-bold text-[var(--color-duo-eel)]">
            <ClipboardCheck className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />
            下单前请想清楚（防扯皮清单）
          </h2>
          <ul className="mt-3 space-y-1.5">
            {entry.guideQuestions.map((q) => (
              <li key={q.question} className="flex gap-2 text-sm leading-6 text-[var(--color-duo-wolf)]">
                <BadgeCheck className="mt-1 size-4 shrink-0 text-[var(--color-duo-green-ink)]" aria-hidden="true" />
                <span>
                  {q.question}
                  {q.required && <span className="text-[var(--color-duo-hare)]">（必填）</span>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-4 grid gap-3 sm:grid-cols-3">
        {[
          { icon: ShieldCheck, title: "全款平台暂存平台保障", body: "付款进平台保障暂存，逐期验收后放款，合同价即实付价。" },
          { icon: Lock, title: "实名 AES 加密", body: "真实身份与联系方式加密落库，平台不承保、不垫资。" },
          { icon: EyeOff, title: "门牌阅后即焚", body: "精确门牌仅服务期可见，结案 24 小时后自动脱敏隐藏。" },
        ].map((s) => (
          <div key={s.title} className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-4 shadow-sm">
            <s.icon className="size-5 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />
            <h3 className="mt-2 text-sm font-bold text-[var(--color-duo-eel)]">{s.title}</h3>
            <p className="mt-1 text-xs leading-5 text-[var(--color-duo-wolf)]">{s.body}</p>
          </div>
        ))}
      </section>
    </PublicShell>
  );
}
