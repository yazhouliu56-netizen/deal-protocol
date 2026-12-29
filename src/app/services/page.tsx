import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { getServiceClient } from "@/lib/supabase-client";
import PublicShell from "@/components/shared/PublicShell";
import {
  CITY_DIRECTORY,
  loadServiceEntries,
  startPriceYuan,
  type ServiceEntry,
} from "@/lib/services/catalog";

/**
 * 批17A 公开服务目录（免登录只读）：价格全部服务端读 ammo_templates 模板区间注入（宪法 #4），
 * 页面零写死价格、零用户 PII；每城×服务仅在种子开放城市生成攻略页（防空壳 SEO）。
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "服务目录与参考价格 | Deal Protocol",
  description:
    "Deal Protocol 平台服务品类与透明参考起价：家政保洁、家电维修、同城跑腿、陪护看护、装修维修、上门按摩等。参考起价以 AI 定制确认价签约，合同价即实付价。",
  openGraph: {
    title: "服务目录与参考价格 | Deal Protocol",
    description: "全部服务品类透明参考起价，点任意城市查看该城价格攻略，一句话 AI 定制发单。",
    type: "website",
  },
};

const VALUE_TYPE_LABEL: Record<ServiceEntry["valueType"], string> = {
  functional: "功能型",
  experiential: "体验型",
  hybrid: "混合型",
};

export default async function ServicesIndexPage() {
  let entries: ServiceEntry[] = [];
  try {
    entries = await loadServiceEntries(getServiceClient());
  } catch {
    entries = [];
  }
  return (
    <PublicShell maxWidth="max-w-4xl" testId="services-index-page">
      <header>
        <p className="text-sm font-bold text-[var(--color-duo-blue-ink)]">服务目录</p>
        <h1 className="mt-1 text-2xl font-black text-[var(--color-duo-eel)]">全部服务与透明参考起价</h1>
        <p className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]">
          价格为模板参考区间（以 AI 定制确认价签约 · 合同价即实付价）：选城市查看该城攻略，或直接点任意品类用一句话 AI 定制发单。
        </p>
      </header>

      {entries.length === 0 ? (
        <p className="mt-8 rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 text-sm leading-6 text-[var(--color-duo-wolf)]" data-testid="services-index-empty">
          服务目录加载中——请稍后再来，或直接回首页用一句话告诉 AI 你想办什么。
        </p>
      ) : (
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {entries.map((e) => (
            <section
              key={e.ammoId}
              className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm"
              data-testid={`service-card-${e.ammoId}`}
            >
              <h2 className="flex items-baseline justify-between gap-2 text-base font-bold text-[var(--color-duo-eel)]">
                <span>{e.category}</span>
                <span className="shrink-0 rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-xs font-medium text-[var(--color-duo-blue-ink)]">
                  {VALUE_TYPE_LABEL[e.valueType]}
                </span>
              </h2>
              <p className="mt-2 text-sm leading-6 text-[var(--color-duo-wolf)]">
                参考起价 <span className="font-black text-[var(--color-duo-eel)]">¥{startPriceYuan(e)} 起</span>
                <span className="text-[var(--color-duo-hare)]">（参考区间 ¥{Math.round(e.base.min)}–¥{Math.round(e.base.max)}，推荐参考 ¥{Math.round(e.base.rec)}）</span>
              </p>
              {e.settled90d > 0 && (
                <p className="mt-1 text-xs leading-5 text-[var(--color-duo-hare)]">近 90 天真实成交 {e.settled90d} 单</p>
              )}
              <div className="mt-3 flex flex-wrap gap-1.5" aria-label={`${e.category}开放城市`}>
                {CITY_DIRECTORY.map((c) => (
                  <Link
                    key={c.slug}
                    href={`/services/${c.slug}/${e.ammoId}`}
                    data-testid={`service-city-link-${e.ammoId}-${c.slug}`}
                    className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] px-3 text-xs font-medium text-[var(--color-duo-blue-ink)] transition hover:border-[var(--color-duo-blue)] hover:bg-[var(--color-duo-blue-mist)]"
                  >
                    {c.name}
                    <ArrowRight className="ml-1 size-3" aria-hidden="true" />
                  </Link>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      <footer className="mt-8 flex items-start gap-2 rounded-2xl bg-[var(--color-duo-polar)] p-4 text-sm leading-6 text-[var(--color-duo-wolf)]">
        <ShieldCheck className="mt-0.5 size-5 shrink-0 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />
        <p>
          全款进入平台保障暂存，逐期验收后放款；平台不承保、不垫资，付款通道均为持牌第三方支付机构。精确门牌仅服务期对当事方可见，结案 24 小时后自动脱敏隐藏。
        </p>
      </footer>
    </PublicShell>
  );
}
