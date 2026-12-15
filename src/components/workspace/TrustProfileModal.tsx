"use client";

import { useEffect, useState } from "react";
import AvatarPreset from "@/components/shared/AvatarPreset";
import { RefreshCw, ShieldCheck, Star } from "lucide-react";
import { useSession } from "@/components/SessionProvider";
import { ModalShell } from "@/components/shared/ModalShell";
import ShareQrPoster from "@/components/shared/ShareQrPoster";

interface TrustProfileData {
  id: string;
  displayName: string;
  avatarPreset: string;
  bio: string | null;
  creditScore: number;
  memberDays: number;
  verified: boolean;
  verifiedLabel: string;
  skillBadges: string[];
  completedAsProvider: number;
  completedAsCustomer: number;
  totalOrders: number;
  completionRate: number;
  avgRating: number;
  reviewCount: number;
  disputeLosses: number;
  subjectiveGoodRate: number | null;
  details: Array<{ alias: string; when: string; passedCount: number | null; comment: string | null; tags: unknown; rating?: number | null; revieweeReply?: string | null }>;
  creditHighlights: Array<{ delta: number; reason: string | null; at: string | null }>;
}

/** 模块1 对方公开信任名片抽屉：只渲染公开白名单 DTO（无联系方式/证件/余额等 PII）。 */
export default function TrustProfileModal({
  userId,
  onClose,
}: {
  userId: string | null;
  onClose: () => void;
}) {
  const { user: viewer } = useSession();
  const [data, setData] = useState<TrustProfileData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // 批12 收藏信赖服务者（本人视角才显示收藏/复约动作）
  const [isFav, setIsFav] = useState(false);
  const [favBusy, setFavBusy] = useState(false);
  const isSelf = !!viewer?.id && viewer.id === userId;
  useEffect(() => {
    if (!userId || isSelf) return;
    let cancelled = false;
    void fetch("/api/favorites")
      .then((r) => r.json().catch(() => null))
      .then((j: { favorites?: Array<{ providerId: string }> } | null) => {
        if (!cancelled) setIsFav((j?.favorites ?? []).some((f) => f.providerId === userId));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [userId, isSelf]);
  const toggleFav = async () => {
    if (!userId || favBusy) return;
    setFavBusy(true);
    try {
      if (isFav) {
        const r = await fetch(`/api/favorites?providerId=${encodeURIComponent(userId)}`, { method: "DELETE" });
        if (r.ok) setIsFav(false);
      } else {
        const r = await fetch("/api/favorites", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ providerId: userId }),
        });
        if (r.ok) setIsFav(true);
      }
    } catch {
      /* 收藏失败保持原状态 */
    } finally {
      setFavBusy(false);
    }
  };

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setLoading(true);
        setError("");
        setData(null);
      }
    });
    void fetch(`/api/users/${userId}/trust-profile`)
      .then(async (r) => {
        const j = (await r.json().catch(() => null)) as { trustProfile?: TrustProfileData; error?: string } | null;
        if (cancelled) return;
        if (!r.ok || !j?.trustProfile) {
          setError(j?.error ?? "名片加载失败，请稍后再试");
          setLoading(false);
          return;
        }
        setData(j.trustProfile);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          setError("网络异常，名片加载失败");
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  if (!userId) return null;

  const goodPct = data?.subjectiveGoodRate != null ? `${Math.round(data.subjectiveGoodRate * 100)}%` : null;

  return (
    <ModalShell open onClose={onClose} label="对方公开信任名片" testId="trust-profile-modal" panelClassName="max-w-md p-5">
        <div className="flex items-start gap-3">
          <AvatarPreset preset={data?.avatarPreset} label={data?.displayName} size={52} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-bold text-[var(--color-duo-eel)]">
              {data ? data.displayName : "对方名片"}
            </p>
            <p className="mt-0.5 text-xs text-[var(--color-duo-wolf)]">
              {data ? `加入平台 ${data.memberDays} 天` : "加载中…"}
            </p>
            {data && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                    data.verified
                      ? "bg-[var(--color-duo-green)]/20 text-[var(--color-duo-green-ink)]"
                      : "bg-[var(--color-duo-polar)] text-[var(--color-duo-wolf)]"
                  }`}
                >
                  {data.verified ? (<span className="inline-flex items-center gap-1"><ShieldCheck className="size-3.5" aria-hidden="true" />实名已核验</span>) : "未实名核验"}
                </span>
                {data.skillBadges.map((b) => (
                  <span key={b} className="rounded-full bg-[var(--color-duo-blue-mist)] px-2 py-0.5 text-[11px] font-bold text-[var(--color-duo-blue-ink)]">
                    {b}
                  </span>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭名片"
            data-testid="trust-close"
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full border border-[var(--color-duo-swan)] text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)]"
          >
            ✕
          </button>
        </div>

        {loading && <p className="py-8 text-center text-sm text-[var(--color-duo-wolf)]">正在加载对方公开名片…</p>}
        {error && (
          <p className="mt-4 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
            {error}
          </p>
        )}

        {data && (
          <div className="mt-4 space-y-4">
            {data.bio && (
              <p className="rounded-xl bg-[var(--color-duo-polar)] px-3 py-2 text-sm leading-6 text-[var(--color-duo-eel)]">{data.bio}</p>
            )}

            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-2xl border border-[var(--color-duo-swan)] px-2 py-3">
                <p className="text-base font-black text-[var(--color-duo-eel)]">{data.creditScore}</p>
                <p className="mt-0.5 text-[11px] text-[var(--color-duo-wolf)]">信用分</p>
              </div>
              <div className="rounded-2xl border border-[var(--color-duo-swan)] px-2 py-3">
                <p className="text-base font-black text-[var(--color-duo-eel)]">{data.totalOrders}</p>
                <p className="mt-0.5 text-[11px] text-[var(--color-duo-wolf)]">累计订单</p>
              </div>
              <div className="rounded-2xl border border-[var(--color-duo-swan)] px-2 py-3">
                <p className="text-base font-black text-[var(--color-duo-eel)]">{data.completionRate}%</p>
                <p className="mt-0.5 text-[11px] text-[var(--color-duo-wolf)]">完成率</p>
              </div>
            </div>

            <div className="space-y-1.5 text-sm text-[var(--color-duo-eel)]">
              <p>作为服务方完成 <b>{data.completedAsProvider}</b> 单 · 作为需求方完成 <b>{data.completedAsCustomer}</b> 单</p>
              <p>
                历史评分 <b>{data.reviewCount > 0 ? `${data.avgRating} / 5` : "暂无"}</b>
                {data.reviewCount > 0 && <span className="text-[var(--color-duo-wolf)]">（{data.reviewCount} 条评价）</span>}
                {goodPct && <span className="text-[var(--color-duo-wolf)]"> · 好评勾选率 {goodPct}</span>}
              </p>
              <p className="text-xs text-[var(--color-duo-wolf)]">{data.verifiedLabel} · 争议败诉 {data.disputeLosses} 次</p>
            </div>

            {data.creditHighlights.length > 0 && (
              <div>
                <h3 className="text-sm font-bold text-[var(--color-duo-eel)]">近期信用正向记录</h3>
                <ul className="mt-1.5 space-y-1 text-xs leading-5 text-[var(--color-duo-wolf)]">
                  {data.creditHighlights.map((h, i) => (
                    <li key={i}>
                      <span className="font-bold text-[var(--color-duo-green-ink)]">+{h.delta}</span> {h.reason ?? "履约加分"}
                      {h.at ? ` · ${new Date(h.at).toLocaleDateString()}` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <h3 className="text-sm font-bold text-[var(--color-duo-eel)]">历史评价（匿名展示）</h3>
              {data.details.length === 0 ? (
                <p className="mt-1.5 text-xs leading-5 text-[var(--color-duo-wolf)]">
                  评价明细将在样本充足并过揭晓期后匿名展示；当前以聚合评分为准。
                </p>
              ) : (
                <ul className="mt-1.5 space-y-2">
                  {data.details.map((r, i) => (
                    <li key={i} className="rounded-xl bg-[var(--color-duo-polar)] px-3 py-2 text-xs leading-5 text-[var(--color-duo-eel)]">
                      <span className="font-bold">{r.alias}</span>
                      <span className="text-[var(--color-duo-hare)]"> · {r.when}</span>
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
            </div>

            {!isSelf && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  data-testid="trust-favorite-btn"
                  disabled={favBusy}
                  onClick={() => void toggleFav()}
                  className={`inline-flex min-h-[44px] items-center rounded-full px-4 text-sm font-bold shadow-sm disabled:opacity-50 ${isFav ? "bg-amber-400 text-neutral-900" : "bg-[var(--color-duo-blue-mist)] text-[var(--color-duo-blue-ink)]"}`}
                >
                  {isFav ? (<span className="inline-flex items-center gap-1"><Star className="size-4" aria-hidden="true" />已收藏 TA</span>) : (<span className="inline-flex items-center gap-1"><Star className="size-4" aria-hidden="true" />收藏 TA</span>)}
                </button>
                <button
                  type="button"
                  data-testid="trust-rebook-btn"
                  onClick={() => {
                    // 名片侧复约：直接定向该服务方（无历史条款预填）；已结算合同页的复约会带条款预填
                    window.location.href = `/?rebookTarget=${encodeURIComponent(userId)}`;
                  }}
                  className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm"
                >
                  <RefreshCw className="mr-1 inline size-4" aria-hidden="true" />再次约 TA
                </button>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <ShareQrPoster
                url={`${window.location.origin}/u/${userId}?ref=${userId}`}
                title="接单名片海报"
                subtitle="把这张名片分享给朋友，扫码即可查看我的公开信用与评价（不含联系方式）。"
                testId="trust-share-qr-btn"
              />
            </div>

            <p className="text-[11px] leading-4 text-[var(--color-duo-hare)]">
              本名片只展示平台公开履约信息（昵称、信用、单数、匿名评价），不含任何联系方式与证件信息。
            </p>
          </div>
        )}
    </ModalShell>
  );
}
