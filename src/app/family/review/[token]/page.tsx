import type { Metadata } from "next";
import { getServiceClient } from "@/lib/supabase-client";
import { loadFamilyReview } from "@/lib/family/review-token";
import { withTimeout } from "@/lib/with-timeout";
import FamilyConfirmButton from "./FamilyConfirmButton";
import PublicShell from "@/components/shared/PublicShell";
import { Users } from "lucide-react";

/**
 * 批19A 子女只读把关页（免登录）：大字高对比核对类目/金额/阶段/约定时间，
 * 零 PII（不含姓名/电话/邮箱/精确门牌）；结案或过期令牌作废提示。
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "家人协助核对 · 服务订单摘要",
  robots: { index: false, follow: false },
};

export default async function FamilyReviewPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  let dto: Awaited<ReturnType<typeof loadFamilyReview>> | null = null;
  try {
    // 第6刀：查库 2s 硬超时——超时按链接无效安全呈现（不悬挂、不泄漏数据）
    dto = await withTimeout(loadFamilyReview(getServiceClient(), token), 2000, "family-review-timeout");
  } catch {
    dto = null;
  }

  if (!dto?.valid) {
    const reasonText =
      dto?.reason === "closed"
        ? "这份订单已经结案或取消，把关链接已作废——不用再核对啦。"
        : dto?.reason === "expired"
          ? "这份把关链接已过期（有效期 7 天），请让家人重新生成一份再核对。"
          : "这份把关链接无效或已被撤销，请确认链接完整后重试，或让家人重新生成。";
    return (
      <PublicShell maxWidth="max-w-xl">
        <div className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6 shadow-sm" data-testid="family-review-invalid">
          <h1 className="flex items-center gap-2 text-2xl font-bold text-[var(--color-duo-eel)]"><Users className="size-6 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />家人协助核对</h1>
          <p className="mt-3 text-lg leading-8 text-[var(--color-duo-eel)]">{reasonText}</p>
        </div>
      </PublicShell>
    );
  }

  return (
    <PublicShell maxWidth="max-w-xl">
      <div className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-6 shadow-sm" data-testid="family-review-card">
        <h1 className="flex items-center gap-2 text-2xl font-bold text-[var(--color-duo-eel)]">
          <Users className="size-6 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />家人协助核对（只读摘要）
        </h1>
        <p className="mt-2 text-base leading-7 text-[var(--color-duo-wolf)]">
          这是家人发来请您帮忙把关的服务订单摘要（不含任何隐私联系方式）。请核对下面金额与内容无误后点确认；如需付款，请让家人本人在平台内完成。
        </p>

        <dl className="mt-5 space-y-3 text-lg leading-8 text-[var(--color-duo-eel)]">
          <div className="flex justify-between gap-3 border-b border-[var(--color-duo-swan)] pb-2">
            <dt className="font-bold">服务项目</dt>
            <dd className="text-right" data-testid="family-review-category">{dto.category}</dd>
          </div>
          <div className="flex justify-between gap-3 border-b border-[var(--color-duo-swan)] pb-2">
            <dt className="font-bold">订单金额</dt>
            <dd className="text-right font-bold" data-testid="family-review-amount">¥{dto.amountYuan}</dd>
          </div>
          {dto.startsAt && (
            <div className="flex justify-between gap-3 border-b border-[var(--color-duo-swan)] pb-2">
              <dt className="font-bold">约定时间</dt>
              <dd className="text-right">{dto.startsAt}</dd>
            </div>
          )}
          {dto.publicArea && (
            <div className="flex justify-between gap-3 border-b border-[var(--color-duo-swan)] pb-2">
              <dt className="font-bold">服务区域</dt>
              <dd className="text-right">{dto.publicArea}</dd>
            </div>
          )}
          <div className="flex justify-between gap-3 border-b border-[var(--color-duo-swan)] pb-2">
            <dt className="font-bold">服务方</dt>
            <dd className="text-right">{dto.providerVerified ? "实名服务方 ✓" : "服务方"}</dd>
          </div>
        </dl>

        {(dto.stages ?? []).length > 0 && (
          <div className="mt-5">
            <h2 className="text-lg font-bold text-[var(--color-duo-eel)]">服务内容分期</h2>
            <ol className="mt-2 space-y-2">
              {(dto.stages ?? []).map((s, i) => (
                <li key={`stage-${i}`} className="flex items-center justify-between rounded-2xl bg-[var(--color-duo-polar)] px-4 py-3 text-base leading-7 text-[var(--color-duo-eel)]">
                  <span>{s.title}</span>
                  <span className="font-bold">¥{s.amountYuan}</span>
                </li>
              ))}
            </ol>
          </div>
        )}

        <FamilyConfirmButton token={token} confirmedInitially={!!dto.confirmedAt} />
        <p className="mt-3 text-sm leading-6 text-[var(--color-duo-wolf)]">
          点确认只是帮家人留痕「已核对过」，不会替任何人付款，也不会改变订单状态。
        </p>
      </div>
    </PublicShell>
  );
}
