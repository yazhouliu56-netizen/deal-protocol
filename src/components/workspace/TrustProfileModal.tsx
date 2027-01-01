"use client";

import { useEffect, useState } from "react";
import AvatarPreset from "@/components/shared/AvatarPreset";
import { Ban, RefreshCw, ShieldCheck, Star } from "lucide-react";
import { useSession } from "@/components/SessionProvider";
import { ModalShell } from "@/components/shared/ModalShell";
import ShareQrPoster from "@/components/shared/ShareQrPoster";
import { ColdStartStrip, PortfolioGallery, ReviewDimsBars } from "@/components/shared/TrustSignals";
import ComplaintReportButton from "@/components/safety/ComplaintReportButton";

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
  details: Array<{ id?: string; contractId?: string; revieweeId?: string; alias: string; when: string; passedCount: number | null; comment: string | null; tags: unknown; rating?: number | null; revieweeReply?: string | null }>;
  creditHighlights: Array<{ delta: number; reason: string | null; at: string | null }>;
  warranty?: { fulfilled: number; breached: number; total: number; rate: number | null } | null;
  gearList?: string[];
  portfolioItems?: Array<{ url: string; caption: string }>;
  badge?: { key: string; label: string } | null;
  coldStart?: boolean;
  reviewDims?: { punctuality: number | null; professionalism: number | null; cleanliness: number | null } | null;
  cityBeatPct?: number | null;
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
  // 批15 拉黑 + 墙面回复/申诉
  const [blocked, setBlocked] = useState(false);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [blockBusy, setBlockBusy] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [appealFor, setAppealFor] = useState<string | null>(null);
  const [appealReason, setAppealReason] = useState("");
  const [appealMsg, setAppealMsg] = useState("");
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
    void fetch("/api/blocks")
      .then((r) => r.json().catch(() => null))
      .then((j: { blocks?: Array<{ blockedId: string }> } | null) => {
        if (!cancelled) setBlocked((j?.blocks ?? []).some((b) => b.blockedId === userId));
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

  const doBlock = async () => {
    if (!userId || blockBusy) return;
    setBlockBusy(true);
    try {
      const r = await fetch("/api/blocks", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ blockedId: userId }),
      });
      if (r.ok) {
        setBlocked(true);
        setConfirmBlock(false);
        setIsFav(false);
      }
    } catch {
      /* 拉黑失败保持原状态可重试 */
    } finally {
      setBlockBusy(false);
    }
  };

  const submitWallReply = async (reviewId: string, contractId?: string) => {
    const reply = (replyDrafts[reviewId] ?? "").trim();
    if (!reply || !contractId) return;
    const r = await fetch(`/api/contracts/${contractId}/review/reply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reply }),
    }).catch(() => null);
    if (r?.ok) setReloadKey((k) => k + 1);
  };

  const submitAppeal = async (reviewId: string) => {
    const reason = appealReason.trim();
    if (!reason) return;
    setAppealMsg("");
    const r = await fetch(`/api/reviews/${reviewId}/appeal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason }),
    }).catch(() => null);
    if (r && r.ok) {
      setAppealMsg("申诉已提交，平台将结合争议与聊天记录复核，处理结果会通知您。");
      setAppealFor(null);
      setAppealReason("");
    } else {
      setAppealMsg("申诉提交失败（可能已有待处理申诉），请稍后再试。");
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
  }, [userId, reloadKey]);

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
                {data.badge && (
                  <span data-testid="trust-badge" className="inline-flex items-center gap-1 rounded-full bg-amber-400 px-2.5 py-0.5 text-[11px] font-black text-neutral-900">
                    <ShieldCheck className="size-3.5" aria-hidden="true" />
                    {data.badge.label}
                  </span>
                )}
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
              <p>作为服务方完成 <b>{data.completedAsProvider}</b> 单 · 作为下单人完成 <b>{data.completedAsCustomer}</b> 单</p>
              <p>
                历史评分 <b>{data.reviewCount > 0 ? `${data.avgRating} / 5` : "暂无"}</b>
                {data.reviewCount > 0 && <span className="text-[var(--color-duo-wolf)]">（{data.reviewCount} 条评价）</span>}
                {goodPct && <span className="text-[var(--color-duo-wolf)]"> · 好评勾选率 {goodPct}</span>}
              </p>
              <p className="text-xs text-[var(--color-duo-wolf)]">{data.verifiedLabel} · 争议败诉 {data.disputeLosses} 次</p>
              {data.warranty && data.warranty.total > 0 && (
                <p className="text-xs font-bold text-[var(--color-duo-eel)]" data-testid="trust-warranty-rate">
                  质保服务 {data.warranty.rate}%（{data.warranty.fulfilled}/{data.warranty.total}）
                </p>
              )}
              {data.cityBeatPct != null && (
                <p className="text-xs font-bold text-[var(--color-duo-eel)]" data-testid="city-beat-badge">
                  同城超越 {data.cityBeatPct}% 的服务方（按已生效口碑批次）
                </p>
              )}
              {data.reviewDims && <ReviewDimsBars dims={data.reviewDims} testId="trust-review-dims" />}
              {(data.gearList ?? []).length > 0 && (
                <div data-testid="trust-gear-list">
                  <p className="text-xs font-bold text-[var(--color-duo-wolf)]">自带装备</p>
                  <p className="mt-1 flex flex-wrap gap-1.5">
                    {(data.gearList ?? []).map((g, gi) => (
                      <span key={`gear-${gi}-${g}`} className="rounded-full bg-[var(--color-duo-blue-mist)] px-2.5 py-0.5 text-xs font-medium text-[var(--color-duo-blue-ink)]">
                        {g}
                      </span>
                    ))}
                  </p>
                </div>
              )}
              {(data.portfolioItems ?? []).length > 0 && (
                <div>
                  <p className="text-xs font-bold text-[var(--color-duo-wolf)]">过往作品</p>
                  <div className="mt-1.5">
                    <PortfolioGallery items={data.portfolioItems ?? []} testIdPrefix="trust-portfolio" />
                  </div>
                </div>
              )}
              {data.coldStart && (
                <ColdStartStrip
                  verifiedLabel={data.verifiedLabel}
                  certCount={data.skillBadges.length}
                  completionRate={data.completionRate}
                  warrantyRate={data.warranty?.rate ?? null}
                  warrantyTotal={data.warranty?.total ?? 0}
                  gearCount={(data.gearList ?? []).length}
                />
              )}
            </div>

            {data.creditHighlights.length > 0 && (
              <div>
                <h3 className="text-sm font-bold text-[var(--color-duo-eel)]">近期信用正向记录</h3>
                <ul className="mt-1.5 space-y-1 text-xs leading-5 text-[var(--color-duo-wolf)]">
                  {data.creditHighlights.map((h, i) => (
                    <li key={i}>
                      <span className="font-bold text-[var(--color-duo-green-ink)]">+{h.delta}</span> {h.reason ?? "服务加分"}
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
                      {/* 批15：被评方在匿名墙回复（不暴露评价人）+ 报复差评申诉 */}
                      {viewer?.id && r.revieweeId === viewer.id && r.id && (
                        <span className="mt-1.5 block">
                          {!r.revieweeReply && r.contractId && (
                            <span className="flex flex-wrap gap-1.5">
                              <input
                                aria-label="回复这条评价"
                                data-testid={`wall-reply-input-${r.id}`}
                                value={replyDrafts[r.id] ?? ""}
                                onChange={(e) => setReplyDrafts((prev) => ({ ...prev, [r.id as string]: e.target.value }))}
                                placeholder="用一句话回复这条评价（限 1 次）"
                                className="min-h-[36px] w-full max-w-[220px] rounded-lg border border-[var(--color-duo-swan)] bg-white px-2 py-1 text-[var(--color-duo-eel)]"
                              />
                              <button
                                type="button"
                                data-testid={`wall-reply-submit-${r.id}`}
                                onClick={() => void submitWallReply(r.id as string, r.contractId)}
                                className="inline-flex min-h-[36px] items-center rounded-full bg-[var(--color-duo-blue-mist)] px-3 font-bold text-[var(--color-duo-blue-ink)] active:scale-[0.98]"
                              >
                                发表回复
                              </button>
                            </span>
                          )}
                          <button
                            type="button"
                            data-testid={`wall-appeal-btn-${r.id}`}
                            onClick={() => setAppealFor(appealFor === r.id ? null : (r.id as string))}
                            className="mt-1 inline-flex min-h-[32px] items-center font-bold text-red-700 underline"
                          >
                            申诉此评（疑似报复差评）
                          </button>
                          {appealFor === r.id && (
                            <span className="mt-1 block">
                              <textarea
                                aria-label="申诉理由"
                                data-testid={`wall-appeal-input-${r.id}`}
                                value={appealReason}
                                onChange={(e) => setAppealReason(e.target.value)}
                                placeholder="说明为何怀疑该评价为报复性低分（如：曾发生争议且对方败诉、服务证据已留存等）"
                                rows={2}
                                className="w-full rounded-lg border border-[var(--color-duo-swan)] bg-white px-2 py-1.5 text-[var(--color-duo-eel)]"
                              />
                              <button
                                type="button"
                                data-testid={`wall-appeal-submit-${r.id}`}
                                onClick={() => void submitAppeal(r.id as string)}
                                className="mt-1 inline-flex min-h-[36px] items-center rounded-full bg-red-600 px-3 font-bold text-white active:scale-[0.98]"
                              >
                                提交申诉，等待平台复核
                              </button>
                              {appealMsg && <span className="mt-1 block text-[var(--color-duo-blue-ink)]" role="status">{appealMsg}</span>}
                            </span>
                          )}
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
                {blocked ? (
                  <span className="inline-flex min-h-[44px] items-center rounded-full bg-zinc-100 px-4 text-sm font-bold text-zinc-500" data-testid="trust-blocked-state">
                    <Ban className="mr-1 inline size-4" aria-hidden="true" />已拉黑 · 不再匹配
                  </span>
                ) : confirmBlock ? (
                  <button
                    type="button"
                    data-testid="trust-block-confirm"
                    disabled={blockBusy}
                    onClick={() => void doBlock()}
                    className="inline-flex min-h-[44px] items-center gap-1 rounded-full bg-red-600 px-4 text-sm font-bold text-white shadow-sm disabled:opacity-50 active:scale-[0.98]"
                  >
                    <Ban className="size-4" aria-hidden="true" />
                    {blockBusy ? "拉黑中…" : "确认拉黑 TA？门牌与聊天立即互锁"}
                  </button>
                ) : (
                  <button
                    type="button"
                    data-testid="trust-block-btn"
                    onClick={() => setConfirmBlock(true)}
                    className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-red-300 bg-white px-4 text-sm font-bold text-red-700 shadow-sm active:scale-[0.98]"
                  >
                    <Ban className="size-4" aria-hidden="true" />
                    拉黑 / 不再匹配
                  </button>
                )}
                {/* 第3A刀：拉黑旁投诉入口（目标即本名片用户） */}
                <ComplaintReportButton targetUserId={userId} testId="trust-complaint-btn" />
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
              本名片只展示平台公开服务信息（昵称、信用、单数、匿名评价），不含任何联系方式与证件信息。
            </p>
          </div>
        )}
    </ModalShell>
  );
}
