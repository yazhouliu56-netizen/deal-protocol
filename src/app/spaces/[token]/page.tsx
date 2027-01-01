import type { Metadata } from "next";
import Link from "next/link";
import { getServiceClient } from "@/lib/supabase-client";
import { loadPublicSharedSpaceByToken } from "@/lib/concierge/space-service";
import { resolveOptionalUser } from "@/lib/concierge/server";
import { withTimeout } from "@/lib/with-timeout";
import PublicShell from "@/components/shared/PublicShell";
import PublicSharedSpaceView from "@/components/concierge/PublicSharedSpaceView";

/**
 * 家庭共享协办空间公开页（/spaces/[token]，第 4 切片）：免登录直开，
 * 数据恒来自 space-projector 白名单脱敏快照；token 失效即温和提示，不下发任何私密字段。
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "我们家的生活协办空间",
  description: "小肥肥管家整理的家庭生活协办看板：近期服务安排、长期委托与省心战绩。",
  robots: { index: false, follow: false },
};

export default async function PublicSharedSpacePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const viewerUserId = await resolveOptionalUser().catch(() => null);
  let snapshot: Awaited<ReturnType<typeof loadPublicSharedSpaceByToken>> = null;
  try {
    snapshot = await withTimeout(
      loadPublicSharedSpaceByToken(token, viewerUserId, getServiceClient()),
      5000,
      "shared-space-timeout",
    ).catch(() => null);
  } catch {
    snapshot = null;
  }

  if (!snapshot) {
    return (
      <PublicShell maxWidth="max-w-xl" testId="public-shared-space-page">
        <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6 shadow-sm" data-testid="public-space-invalid">
          <h1 className="text-xl font-black text-[var(--color-duo-eel)]">这个链接已经失效啦</h1>
          <p className="mt-2 text-sm leading-relaxed text-[var(--color-duo-wolf)]">
            协办空间的分享链接可能已被主人作废或更换。想继续了解近期安排，可以请家里人重新发一个新链接；
            想要同款管家？点下方就能免费体验小肥肥 AI 管家。
          </p>
          <Link
            href="/concierge"
            data-testid="public-space-invalid-cta"
            className="mt-4 inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-[var(--color-duo-eel)] shadow-sm"
          >
            前往体验小肥肥 AI 管家
          </Link>
        </section>
      </PublicShell>
    );
  }

  return (
    <PublicShell maxWidth="max-w-xl" testId="public-shared-space-page">
      <PublicSharedSpaceView snapshot={snapshot} />
    </PublicShell>
  );
}
