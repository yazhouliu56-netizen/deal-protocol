"use client";

import { ShieldCheck } from "lucide-react";
import { formatYuan } from "@/lib/format";
import Batch21ContractPanel from "./Batch21ContractPanel";
import DisputeCenter from "./DisputeCenter";
import GuardStrip from "@/components/guard/GuardStrip";
import { ContractSettledActions } from "./ContractSettledPanels";
import { primaryBtn } from "./contract-workspace-shared";
import { useContractBag } from "./contract-workspace-shared";

export default function ContractSafetyPanel() {
  const { contract, reviewInfo, myReviewState, setReviewUnlockAt, setReviewCooldown, splits, busy, myRating, setMyRating, reviewDims, setReviewDims, myComment, setMyComment, myPrivateNote, setMyPrivateNote, contractId, loadAll, isCustomer, isProvider, isParty, submitReview, askBlockOther, doSos, fund, otherPartyId, blockedEither, reviewCooldownActive, reviewUnlockClock } = useContractBag();
  return (
    <>
      <div className="space-y-6" data-testid="contract-tab-panel-safety">
          {isParty && <Batch21ContractPanel contractId={contract.id} isProvider={isProvider} isCustomer={isCustomer} fundStatus={fund} slot="safety" />}
          {contract.demand_id && (
            <GuardStrip
              demandId={contract.demand_id}
              contractId={contract.id}
              onSilentSos={() => void doSos(true)}
              compact
            />
          )}
          {isParty &&           <DisputeCenter
            key={`${contractId}:${String(contract?.dispute_status ?? "")}`}
            contractId={contractId}
            amountYuan={Number(contract?.amount ?? 0)}
            stageLabel={["尚未开始", "已接单", "已出发", "已到达现场", "服务进行中", "已完成"][Math.max(0, Math.min(5, contract?.service_stage ?? 0))]}
            onChanged={() => void loadAll()}
            otherUserId={otherPartyId}
            onBlockRequest={askBlockOther}
          />}
      {isParty && (fund === "COMPLETED" || fund === "SATISFACTION_HELD") && (
        <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm" data-testid="settling-block">
          <h2 className="font-bold text-[var(--color-duo-eel)]">结算处理中</h2>
          <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">
            服务已完成，款项正在结算分账中。分账明细生成后将在这里展示：服务方实得与平台抽佣会逐项列明。
          </p>
        </section>
      )}

      {isParty && fund === "SETTLED" && (
        <section className="space-y-4 rounded-2xl border border-[var(--color-duo-green)]/40 bg-[var(--color-duo-polar)] p-5">
          <h2 className="font-bold text-[var(--color-duo-green-ink)]">已结算 · 分账结果</h2>
          {splits.length === 0 ? (
            <p className="text-sm text-[var(--color-duo-green-ink)]">分账记录生成中…</p>
          ) : (
            <ul className="space-y-1 text-sm text-[var(--color-duo-green-ink)]">
              {splits.map((s) => (
                <li key={s.id}>
                  {s.receiver_type === "PROVIDER" ? "服务方实得" : s.receiver_type === "PLATFORM" ? "平台（含佣金/通道/质管）" : s.receiver_type}
                  ：{formatYuan((s.split_amount / 100))}
                </li>
              ))}
            </ul>
          )}

          {/* 批12 留存：收藏信赖对方 + 一键复约老熟人（买家复约带上次协议预填）——批13 抽至 ContractSettledActions */}
          <ContractSettledActions
            contractId={contractId}
            customerId={contract?.customer_id}
            providerId={contract?.provider_id}
            isCustomer={isCustomer}
            onBlockOther={askBlockOther}
            blockedOther={blockedEither}
          />

          {/* 批15 信息迷雾：单笔合同页绝不亮对方评分/评语（只回本人回执 + 对方提交状态） */}
          <div className="rounded-2xl bg-white p-4" data-testid="review-mist-zone">
            <h3 className="text-sm font-semibold text-[var(--color-duo-eel)]">双方互评（匿名口碑池）</h3>
            <p className="mt-1 text-xs leading-5 text-[var(--color-duo-wolf)]">
              为防单笔对号入座报复，本单互评不单独亮分、不署名展示；评分已匿名纳入周期批次口碑池，满额或到期后在对方主页统一刷新。
            </p>
            <div className="mt-2 space-y-1 text-sm text-[var(--color-duo-wolf)]">
              {myReviewState === "none" && <p>还没有评价，结算后双方各可评一次，评价将匿名展示在对方主页，好评能提升接单机会。</p>}
              {myReviewState === "blind" && (
                <p className="rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 font-bold text-[var(--color-duo-blue-ink)]" data-testid="review-blind-note">
                  您已评价（{reviewInfo.myRating ?? myRating}★），待对方提交或期满后进入匿名口碑池——双方都看不到对方对本单的评分与评语。
                </p>
              )}
              {myReviewState === "done" && (
                <div className="space-y-1" data-testid="review-done-note">
                  <p className="font-bold text-[var(--color-duo-green-ink)]">
                    您已评价过本合同（{reviewInfo.myRating ?? myRating}★），{reviewInfo.peerSubmitted ? "对方也已提交" : "对方期满未评"}，评分已匿名纳入周期批次口碑池，感谢反馈。
                  </p>
                  {reviewInfo.onWall ? (
                    <p className="text-xs text-[var(--color-duo-wolf)]">本单评价已进入对方主页的匿名口碑墙，可在对方名片中查看匿名展示与回复。</p>
                  ) : (
                    <p className="text-xs text-[var(--color-duo-wolf)]">口碑墙按批次统一刷新（累计满额或周期到后，与其他评价打乱顺序匿名上墙）。</p>
                  )}
                  {reviewInfo.peerReplyOnMine && (
                    <p className="rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2 text-sm text-[var(--color-duo-eel)]" data-testid="review-reply-shown">
                      对方回复：{reviewInfo.peerReplyOnMine}
                    </p>
                  )}
                </div>
              )}
            </div>
            {myReviewState === "none" && reviewCooldownActive && (
              <div className="mt-3 rounded-2xl border border-[var(--color-duo-swan)] bg-[var(--color-duo-blue-mist)] p-4" data-testid="review-cooldown-card">
                <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-blue-ink)]"><ShieldCheck className="size-4" aria-hidden="true" />评价冷静期中（防当面索要好评）</p>
                <p className="mt-1 text-sm leading-6 text-[var(--color-duo-eel)]">
                  为防当面索要好评、保障真实评价，系统将于 <span className="font-bold" data-testid="review-unlock-clock">{reviewUnlockClock}</span> 自动解锁评价按钮。
                  现在就可以把手机收起来，回去路上再安心评价——推迟评价不会影响服务方到账与任何权益。
                </p>
                {process.env.NODE_ENV !== "production" && (
                  <button
                    type="button"
                    data-testid="dev-unlock-review-btn"
                    className="mt-2 inline-flex min-h-[44px] items-center rounded-full border border-dashed border-[var(--color-duo-blue)] bg-white px-4 text-sm font-bold text-[var(--color-duo-blue-ink)]"
                    onClick={() => {
                      void fetch(`/api/contracts/${contractId}/dev-unlock-review`, { method: "POST" })
                        .then((r) => (r.ok ? r.json() : null))
                        .then((j: { reviewUnlockAt?: string } | null) => {
                          if (j?.reviewUnlockAt) {
                            setReviewUnlockAt(j.reviewUnlockAt);
                            setReviewCooldown(false);
                          }
                        })
                        .catch(() => {});
                    }}
                  >
                    开发环境：提前解锁评价（dev-unlock）
                  </button>
                )}
              </div>
            )}
            {myReviewState === "none" && !reviewCooldownActive && (
              <div className="mt-3 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-[var(--color-duo-wolf)]">我给对方打分：</span>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      onClick={() => {
                        setMyRating(n);
                        setReviewDims({ punctuality: n, professionalism: n, cleanliness: n });
                      }}
                      className={`rounded-full px-2.5 py-1 text-sm ${myRating === n ? "bg-amber-500 text-white" : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"}`}
                    >
                      {n}★
                    </button>
                  ))}
                  <span className="w-full text-xs text-[var(--color-duo-hare)]">三维分项已默认跟随主星，可单独微调（匿名入池、批次上墙后展示）：</span>
                  {(
                    [
                      ["punctuality", "守时守约"],
                      ["professionalism", "专业技能"],
                      ["cleanliness", "规范整洁"],
                    ] as const
                  ).map(([dimKey, dimLabel]) => (
                    <span key={dimKey} className="inline-flex items-center gap-1" data-testid={`review-dim-${dimKey}`}>
                      <span className="text-xs text-[var(--color-duo-wolf)]">{dimLabel}：</span>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button
                          key={n}
                          type="button"
                          data-testid={`review-dim-${dimKey}-${n}`}
                          aria-label={`${dimLabel}${n}星`}
                          onClick={() => setReviewDims((prev) => ({ ...prev, [dimKey]: n }))}
                          className={`rounded-full px-2 py-0.5 text-xs ${reviewDims[dimKey] === n ? "bg-[var(--color-duo-blue)] text-white" : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-wolf)]"}`}
                        >
                          {n}★
                        </button>
                      ))}
                    </span>
                  ))}
                  <input className="w-full max-w-xs rounded-lg border border-[var(--color-duo-swan)] px-3 py-1.5 text-base min-h-[44px]" placeholder="评价一句话（可选）" value={myComment} onChange={(e) => setMyComment(e.target.value)} />
                  <button onClick={() => void submitReview()} disabled={busy === "review"} className={primaryBtn}>
                    {busy === "review" ? "提交中…" : "提交评价"}
                  </button>
                </div>
                <input
                  aria-label="仅平台可见的私密反馈"
                  data-testid="review-private-feedback-input"
                  className="min-h-[44px] w-full max-w-md rounded-lg border border-dashed border-[var(--color-duo-swan)] bg-white px-3 py-1.5 text-base text-[var(--color-duo-eel)]"
                  placeholder="仅平台风控可见的安全/体验私密反馈（可选，绝不对外展示）"
                  value={myPrivateNote}
                  onChange={(e) => setMyPrivateNote(e.target.value)}
                />
              </div>
            )}
          </div>
        </section>
      )}
      </div>
    </>
  );
}
