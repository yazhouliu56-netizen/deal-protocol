"use client";

import { useEffect, useState } from "react";
import { DEMAND_STATUS_LABELS, MILESTONE_LABELS, formatCountdown, UNKNOWN_STATUS_LABEL } from "./status-labels";
import { Bot, Camera, CircleCheck, Handshake, MapPin, ShieldCheck, Sparkles, TriangleAlert, Wrench } from "lucide-react";
import ContractReschedulePanel from "./ContractReschedulePanel";
import ContractAddendumPanel from "./ContractAddendumPanel";
import Batch21ContractPanel from "./Batch21ContractPanel";
import EldercareArrivalHealthCheck from "./EldercareArrivalHealthCheck";
import SafetyBriefingComposer from "./SafetyBriefingComposer";
import SafetyBriefingCard, { type SafetyBriefingData } from "./SafetyBriefingCard";
import PreVisitConfirmCard from "./PreVisitConfirmCard";
import SafetyAbortCard from "./SafetyAbortCard";
import { RevisionScopeAdviceNote } from "./RevisionScopeHint";
import { SafetyHotlines, ELDER_FALL_SOP_TIP } from "@/components/guard/GuardStrip";
import { inputCls, primaryBtn, ghostBtn } from "./contract-workspace-shared";
import { useContractBag } from "./contract-workspace-shared";

export default function ContractFulfillPanel() {
  const { contract, demandStatus, demandProtocolId, sosSent, setSosSent, rideChecked, setRideChecked, etaInfo, sopGuide, sopChecked, setSopChecked, sosCardText, setSosCardText, demandTitle, onlineOnlyShow, arrivalConfirmedAt, arrivalCodeShow, arrivalDistanceM, arrivalCodeInput, setArrivalCodeInput, elderHealth, setElderHealth, proofGallery, setLightboxUrl, setRevisionTarget, setRevisionText, revisionBusy, feeWaiverPreview, busy, setConfirmState, nowMs, inspectBusyId, inspectResults, submitNotes, setSubmitNotes, cleanupConfirmed, setCleanupConfirmed, proofImages, setProofImages, fulfillErrs, contractId, user, loadAll, terms, isEldercare, isCustomer, isProvider, isParty, advanceLabel, nextStatus, act, postJson, submitReschedule, respondReschedule, advance, submitMilestone, pickProofImages, inspectMilestone, askRelease, askCancel, doConfirmArrival, askSos, fund, rideOverdue, displayMilestones, fulfillRank } = useContractBag();
  // 第2-1B刀：最新《今日安心简报》读回展示（服务方经录入卡发送后即时刷新）。
  const [briefing, setBriefing] = useState<SafetyBriefingData | null>(null);
  useEffect(() => {
    if (!isParty || !contractId) return;
    let cancelled = false;
    void fetch(`/api/contracts/${contractId}/briefing`)
      .then((r) => (r.ok ? (r.json() as Promise<{ briefing?: SafetyBriefingData | null }>) : null))
      .then((j) => { if (!cancelled && j?.briefing) setBriefing(j.briefing); })
      .catch(() => { /* 简报预读失败不阻断履约主链 */ });
    return () => { cancelled = true; };
  }, [contractId, isParty]);
  return (
    <>
      <div className="space-y-6" data-testid="contract-tab-panel-fulfill">
          {isParty && <Batch21ContractPanel contractId={contract.id} isProvider={isProvider} isCustomer={isCustomer} fundStatus={fund} slot="fulfill" />}
      {isParty && fund === "HELD" && (
        <section className="space-y-4 rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
          <h2 className="font-bold text-[var(--color-duo-eel)]">服务进度与分期验收</h2>
          {/* 批12 行前友好改期：已平台暂存、开工前、改期 <2 次时可发起；待处理时对方见对比卡（批13 抽至 ContractReschedulePanel） */}
          <ContractReschedulePanel
            rescheduleRequest={contract?.reschedule_request}
            rescheduleCount={contract?.reschedule_count}
            serviceStage={contract?.service_stage}
            startsAt={terms.startsAt}
            myUserId={user?.id}
            busy={busy}
            waiverCardAvailable={feeWaiverPreview?.waiverCardAvailable ?? false}
            onSubmit={submitReschedule}
            onAgreeRequest={() => setConfirmState({
              title: "同意改期？",
              body: <p className="text-sm leading-6 text-[var(--color-duo-eel)]">同意后约定时间将更新为新时间（免违约金），合同条款与法律全文同步刷新。</p>,
              confirmLabel: "同意改期",
              action: () => void respondReschedule("agree"),
            })}
            onRejectRequest={() => setConfirmState({
              title: "保持原时间？",
              body: <p className="text-sm leading-6 text-[var(--color-duo-eel)]">拒绝后保持原约定时间不变，本次改期申请作废。</p>,
              confirmLabel: "保持原时间",
              action: () => void respondReschedule("reject"),
            })}
          />
          {/* 批19B AI 行前工具清单与防背锅 SOP：服务方 HELD 后顶部折叠卡（生成一次缓存，勾选自检） */}
          {isProvider && fund === "HELD" && sopGuide && (
            <details className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-4" data-testid="provider-sop-card" open>
              <summary className="cursor-pointer text-sm font-bold text-[var(--color-duo-eel)]">
                <Wrench className="mr-1 inline size-4" aria-hidden="true" />AI 行前工具清单与防背锅 SOP（出发前自检）
                <span className="ml-2 text-[11px] font-medium text-[var(--color-duo-hare)]">{sopGuide.source === "template" ? "模板规则版" : "AI 生成 · 已缓存"}</span>
              </summary>
              <div className="mt-3 space-y-3">
                <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs leading-5 font-semibold text-amber-900" data-testid="provider-sop-elder-fall-tip">
                  {ELDER_FALL_SOP_TIP}
                </p>
                <div>
                  <p className="text-xs font-bold text-[var(--color-duo-wolf)]">出发前必带工具与耗材（点击打勾自检）</p>
                  <ul className="mt-1.5 space-y-1">
                    {sopGuide.tools.map((t, i) => (
                      <li key={`sop-tool-${i}`}>
                        <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm text-[var(--color-duo-eel)]">
                          <input
                            type="checkbox"
                            data-testid={`sop-tool-check-${i}`}
                            className="size-5 shrink-0 accent-[var(--color-duo-green)]"
                            checked={sopChecked[`tool-${i}`] === true}
                            onChange={(e) => setSopChecked((prev) => ({ ...prev, [`tool-${i}`]: e.target.checked }))}
                          />
                          {t}
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>
                {sopGuide.steps.length > 0 && (
                  <div>
                    <p className="text-xs font-bold text-[var(--color-duo-wolf)]">到场规范作业 SOP</p>
                    <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm leading-6 text-[var(--color-duo-eel)]">
                      {sopGuide.steps.map((s, i) => (
                        <li key={`sop-step-${i}`}>{s}</li>
                      ))}
                    </ol>
                  </div>
                )}
                {sopGuide.tips.length > 0 && (
                  <div>
                    <p className="text-xs font-bold text-[var(--color-duo-wolf)]">老法师防背锅避坑提示</p>
                    <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-6 text-[var(--color-duo-eel)]">
                      {sopGuide.tips.map((s, i) => (
                        <li key={`sop-tip-${i}`}>{s}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </details>
          )}

          {/* 批19C 互助搭子局碰面签到：双方到齐后守约金全额退回 + 正向加分 */}
          {terms.topologyMode === "buddy_meetup" && fund === "HELD" && (
            <div className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-4" data-testid="buddy-arrive-card">
              <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]"><Handshake className="size-4" aria-hidden="true" />互助搭子碰面签到</p>
              <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">
                双方碰面后各点一次签到（页面核验口令）；双方确认到齐，守约金立刻全额原路退回并正向加信用分。一方未到场请联系平台处理。
              </p>
              <button
                type="button"
                data-testid="buddy-arrive-btn"
                disabled={busy === "buddy-arrive"}
                onClick={async () => {
                  if (!contract.demand_id) return;
                  try {
                    const r = await fetch(`/api/demands/${contract.demand_id}/buddy-arrive`, { method: "POST" });
                    const j = (await r.json().catch(() => null)) as { bothArrived?: boolean } | null;
                    if (r.ok) await loadAll();
                    void j;
                  } catch {
                    /* 签到失败保持按钮，下次重试 */
                  }
                }}
                className="mt-2 inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm active:scale-[0.98]"
              >
                {busy === "buddy-arrive" ? "签到中…" : (<span className="inline-flex items-center gap-1"><Handshake className="size-4" aria-hidden="true" />碰面签到 / 核验口令</span>)}
              </button>
            </div>
          )}

          {/* 全站重整第2B批：现场勘验补充项目区抽至 ContractAddendumPanel（两步：同意→accepted_unpaid→去支付，特权文案/testid 原样） */}
          <ContractAddendumPanel
            contractId={contractId}
            fundStatus={fund}
            isProvider={isProvider}
            isCustomer={isCustomer}
            materialMode={terms.materialMode}
            inspectionFeeYuan={terms.inspectionFeeYuan}
            contractAmount={Number(contract.amount ?? 0)}
            onConfirmRequest={(r) => setConfirmState(r)}
            onChanged={loadAll}
          />

          {/* 第2-1B刀：今日安心简报展示（双边）+ 服务方录入卡（20秒语音/手填 + 跌倒隐患随手查） */}
          <SafetyBriefingCard briefing={briefing} />
          {isProvider && <SafetyBriefingComposer contractId={contractId} onSubmitted={setBriefing} />}
          {/* 第2-2B刀：行前确认与破冰边界卡（仅留痕展示，不硬拦出发） */}
          <PreVisitConfirmCard contractId={contractId} isProvider={isProvider} />
          {/* 第2-4B刀：服务者安全撤离（仅服务方，行前卡后/SOS 前） */}
          {isProvider && <SafetyAbortCard contractId={contractId} />}

          {/* 批18 买家轻 ETA 时间线：线下单在途档位与预计到达（无地图针点/无坐标，只出步骤与公里档） */}
          {isCustomer && fund === "HELD" && !onlineOnlyShow && etaInfo && etaInfo.steps.length > 0 && (
            <div className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-4" data-testid="eta-timeline">
              <p className="text-sm font-bold text-[var(--color-duo-eel)]">
                服务进度
                {etaInfo.etaClock && <span className="ml-2 text-xs font-medium text-[var(--color-duo-blue-ink)]">预计 {etaInfo.etaClock} 到达</span>}
              </p>
              <ol className="mt-2 flex flex-wrap items-center gap-2" aria-label="服务进度时间线">
                {etaInfo.steps.map((s, i) => (
                  <li key={s.key} data-testid={`eta-step-${s.key}`} className="flex items-center gap-2">
                    <span
                      className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                        s.state === "done"
                          ? "bg-[var(--color-duo-green)] text-neutral-900"
                          : s.state === "current"
                            ? "bg-[var(--color-duo-blue)] text-white"
                            : "bg-[var(--color-duo-polar)] text-[var(--color-duo-hare)]"
                      }`}
                    >
                      {s.state === "done" ? "✓" : i + 1}
                    </span>
                    <span className={`text-sm ${s.state === "current" ? "font-bold text-[var(--color-duo-eel)]" : "text-[var(--color-duo-wolf)]"}`}>
                      {s.label}
                      {s.detail && <span className="block text-xs font-medium text-[var(--color-duo-blue-ink)]">{s.detail}</span>}
                    </span>
                    {i < etaInfo.steps.length - 1 && <span aria-hidden className="text-[var(--color-duo-hare)]">→</span>}
                  </li>
                ))}
              </ol>
            </div>
          )}

          {/* 8A 单轨时间线：出发→到场→开工在条上推进，最后交验在下方分期卡完成（同一套凭证规则）。
              模块5：纯线上单分流为 已平台暂存待办理→开始办理→提交交付成果，不渲染出发/到场。 */}
          <div className="rounded-2xl bg-[var(--color-duo-polar)] p-4" data-testid="fulfill-strip">
            <ol className="flex flex-wrap items-center gap-2" aria-label="服务进度">
              {(onlineOnlyShow ? ["已平台暂存待办理", "开始办理", "提交交付成果并交验"] : ["出发", "到场", "开工", "交验"]).map((label, i) => {
                const rank = onlineOnlyShow ? (demandStatus === "COMPLETED" ? 2 : demandStatus === "STARTED" ? 1 : 0) : fulfillRank;
                const done = rank > i;
                const current = rank === i;
                return (
                  <li key={label} aria-current={current ? "step" : undefined} className="flex items-center gap-2">
                    <span
                      className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                        done ? "bg-[var(--color-duo-green)] text-neutral-900" : current ? "bg-[var(--color-duo-blue)] text-white" : "bg-white text-[var(--color-duo-hare)]"
                      }`}
                    >
                      {done ? "✓" : i + 1}
                    </span>
                    <span className={`text-sm ${current ? "font-bold text-[var(--color-duo-eel)]" : done ? "text-[var(--color-duo-blue-ink)]" : "text-[var(--color-duo-hare)]"}`}>
                      {label}
                    </span>
                    {i < (onlineOnlyShow ? 2 : 3) && <span aria-hidden className="text-[var(--color-duo-hare)]">→</span>}
                  </li>
                );
              })}
            </ol>
            <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">
              当前进度：{DEMAND_STATUS_LABELS[demandStatus ?? ""] ?? UNKNOWN_STATUS_LABEL}
            </p>
            {isProvider && nextStatus === "ARRIVED" && !onlineOnlyShow && (<EldercareArrivalHealthCheck demandId={contract.demand_id ?? ""} title={demandTitle} category={terms.title} disabled={busy === "advance-ARRIVED"} onChange={setElderHealth} />)}
            {isProvider && nextStatus && nextStatus !== "COMPLETED" && (
              <button onClick={() => void advance(nextStatus)} disabled={busy === `advance-${nextStatus}` || (isEldercare && nextStatus === "ARRIVED" && !elderHealth.confirmed)} className={`${primaryBtn} mt-3`}>
                {busy === `advance-${nextStatus}` ? "提交中…" : advanceLabel[nextStatus] ?? `推进到 ${nextStatus}`}
              </button>
            )}
            {/* 模块5 开工确认完成：未确认到场时可输入买家告知的 4 位码，或等买家点确认到达 */}
            {isProvider && nextStatus === "STARTED" && !onlineOnlyShow && !arrivalConfirmedAt && (
              <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="arrival-code-row">
                <input
                  aria-label="到场确认码"
                  data-testid="arrival-code-input"
                  value={arrivalCodeInput}
                  onChange={(e) => setArrivalCodeInput(e.target.value.replace(/[^\d]/g, "").slice(0, 4))}
                  placeholder="4 位到场确认码（问买家要）"
                  inputMode="numeric"
                  className="min-h-[44px] w-44 rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
                />
                <span className="text-[11px] text-[var(--color-duo-wolf)]">或等买家在合同页点「确认到达」/ 在订单附近定位后直接开工</span>
              </div>
            )}
            {/* 模块5 客户确认到达（旧页双确认第二票接回新合同页） */}
            {isCustomer && demandStatus === "ARRIVED" && !arrivalConfirmedAt && contract.demand_id && (
              <div className="mt-3 rounded-2xl bg-white px-3.5 py-3 shadow-sm" data-testid="confirm-arrival-card">
                <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]">
                  <MapPin className="size-4 text-[var(--color-duo-blue-ink)]" aria-hidden="true" />
                  服务方已到场{arrivalDistanceM != null ? `（定位距离约 ${arrivalDistanceM} 米）` : "（定位未核验）"}
                </p>
                {arrivalCodeShow && (
                  <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
                    到场确认码 <b className="text-base tracking-widest text-[var(--color-duo-blue-ink)]">{arrivalCodeShow}</b>（当面告诉师傅让他输入开工，或直接点下方确认）
                  </p>
                )}
                <button
                  type="button"
                  data-testid="confirm-arrival-btn"
                  disabled={busy === "confirm-arrival"}
                  onClick={() => void doConfirmArrival()}
                  className={`${primaryBtn} mt-2`}
                >
                  {busy === "confirm-arrival" ? "确认中…" : "确认师傅已到达"}
                </button>
              </div>
            )}
            {arrivalConfirmedAt && (
              <p className="mt-2 flex items-center gap-1.5 text-xs font-bold text-[var(--color-duo-green-ink)]" data-testid="arrival-confirmed-note">
                <CircleCheck className="size-4" aria-hidden="true" />
                已确认师傅到达{arrivalDistanceM != null ? `（定位距离约 ${arrivalDistanceM} 米）` : ""}
              </p>
            )}
            {isProvider && nextStatus === "COMPLETED" && (
              <p className="mt-2 text-sm text-[var(--color-duo-blue-ink)]">
                已到交验环节：在下方分期卡备齐凭证（照片每张算 1 条、说明算 1 条，至少 2 条）后点「提交交付验收」即完成完工申报。
              </p>
            )}
            {isProvider && !nextStatus && demandStatus === "COMPLETED" && (
              <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">已申报完工，等待下单人逐期验收放款。</p>
            )}
          </div>

          <div className="space-y-3">
            {displayMilestones.map((m) => (
              <div key={m.id} className="rounded-2xl border border-[var(--color-duo-swan)] px-4 py-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium text-[var(--color-duo-eel)]">第{m.step_number}期 · {m.title}</span>
                  <span className="text-[var(--color-duo-wolf)]">¥{m.amount}</span>
                  <span className="rounded-full bg-[var(--color-duo-polar)] px-2 py-0.5 text-xs text-[var(--color-duo-wolf)]">{MILESTONE_LABELS[m.status] ?? UNKNOWN_STATUS_LABEL}</span>
                </div>
                {/* 模块5 整改意见条（退回后对双方可见，驳回后重交也保留历史） */}
                {(m.revision_count ?? 0) > 0 && m.revision_comment && (
                  <p className="mt-2 rounded-2xl bg-amber-50 px-3 py-2 text-sm leading-6 text-amber-900" data-testid="revision-bar" role="alert">
                    <b>整改意见（第{m.revision_count}次退回）：</b>{m.revision_comment}
                    <RevisionScopeAdviceNote advice={terms.revisionScopeAdvice} />
                    {m.status === "SUBMITTED" ? " · 已按意见重新提交，待验收" : ""}
                  </p>
                )}
                {/* 模块5 到期自动放款倒计时（submitted 后方显示） */}
                {m.status === "SUBMITTED" && m.auto_confirm_at && (
                  <p className="mt-1.5 text-xs font-bold text-[var(--color-duo-blue-ink)]" data-testid="auto-release-countdown">
                    {(() => {
                      const left = Date.parse(m.auto_confirm_at) - (nowMs || Date.now());
                      return left > 0
                        ? `无异议自动放款倒计时：还剩 ${formatCountdown(left)}（到期系统自动确认放款）`
                        : "已到期，系统即将自动确认放款";
                    })()}
                  </p>
                )}
                {/* 模块5 原图画廊：已交验真图 + 说明原文（买卖双方直览核对） */}
                {proofGallery[m.id] && proofGallery[m.id].images.length > 0 && (
                  <div className="mt-2" data-testid="proof-gallery">
                    <div className="flex flex-wrap gap-2">
                      {proofGallery[m.id].images.map((u, i) => {
                        // 批21 纯线上防盗：验收放款前仅水印预览（禁原图灯箱），放款后解锁
                        const wmLocked =
                          (terms.isRemote === true || terms.bizParams?.onlineOnly === true) &&
                          (fund as string) !== "SETTLED" &&
                          (fund as string) !== "COMPLETED";
                        return (
                        <button
                          key={i}
                          type="button"
                          aria-label={`查看完工照片 ${i + 1}`}
                          onClick={() => { if (!wmLocked) setLightboxUrl(u); }}
                          className="relative overflow-hidden rounded-2xl shadow-sm"
                          data-testid={wmLocked ? "evidence-watermark-lock" : undefined}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element -- 存证真图 dataURL */}
                          <img src={u} alt={`完工照片 ${i + 1}`} className={`h-24 w-24 object-cover ${wmLocked ? "opacity-70" : ""}`} />
                          {wmLocked && (
                            <span className="absolute inset-0 flex items-center justify-center px-1 text-center text-[10px] font-black leading-3 text-white drop-shadow">
                              平台防盗水印预览<br />放款后解锁原文件
                            </span>
                          )}
                        </button>
                        );
                      })}
                    </div>
                    {proofGallery[m.id].description && (
                      <p className="mt-1.5 text-xs leading-5 text-[var(--color-duo-wolf)]">交付说明：{proofGallery[m.id].description}</p>
                    )}
                  </div>
                )}
                {isProvider && (m.status === "PENDING" || m.status === "HELD") && (
                  <div className="mt-2">
                    <div className="flex flex-wrap gap-2">
                      <input
                        className={`${inputCls} max-w-md`}
                        placeholder="交付说明（可选，提交时存证）"
                        value={submitNotes[m.id] ?? ""}
                        onChange={(e) => setSubmitNotes((prev) => ({ ...prev, [m.id]: e.target.value }))}
                      />
                      <button onClick={() => void submitMilestone(m)} disabled={busy === `submit-${m.id}`} className={ghostBtn}>
                        {busy === `submit-${m.id}` ? "提交中…" : "提交交付验收"}
                      </button>
                      {/* 模块10 防退回预检：提交前只读自检（不落验收状态） */}
                      <button
                        type="button"
                        data-testid="proof-precheck-btn"
                        disabled={inspectBusyId === m.id}
                        onClick={() => void inspectMilestone(m)}
                        className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-[var(--color-duo-blue-mist)] px-4 text-sm font-bold text-[var(--color-duo-blue-ink)] disabled:opacity-50"
                      >
                        {inspectBusyId === m.id ? "AI 预检中…" : (<span className="inline-flex items-center gap-1"><Sparkles className="size-4" aria-hidden="true" />AI 交验前预检（防被退回）</span>)}
                      </button>
                    </div>
                    {/* 7B 交验真图：拍照/选图（自动压缩），提交后存证供买家 AI 初检真图比对 */}
                    <div className="mt-2" data-testid="proof-upload">
                      {(proofImages[m.id] ?? []).length > 0 && (
                        <div className="mb-2 flex flex-wrap gap-2">
                          {(proofImages[m.id] ?? []).map((p, i) => (
                            <span key={i} className="relative inline-block">
                              {/* eslint-disable-next-line @next/next/no-img-element -- 本地预览 dataURL */}
                              <img src={p} alt={`完工照片${i + 1}`} className="h-16 w-16 rounded-2xl object-cover" />
                              <button
                                type="button"
                                aria-label="移除照片"
                                onClick={() =>
                                  setProofImages((prev) => ({
                                    ...prev,
                                    [m.id]: (prev[m.id] ?? []).filter((_, x) => x !== i),
                                  }))
                                }
                                className="absolute -right-1.5 -top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--color-duo-eel)] text-xs text-white"
                              >
                                ×
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        multiple
                        aria-label={`第${m.step_number}期完工照片`}
                        className="block w-full max-w-md text-sm text-[var(--color-duo-wolf)] file:mr-2 file:min-h-[44px] file:rounded-full file:border file:border-[var(--color-duo-swan)] file:bg-white file:px-3 file:text-xs file:font-medium"
                        onChange={(e) => {
                          void pickProofImages(m.id, e.target.files);
                          e.target.value = "";
                        }}
                      />
                      <p className="mt-1 text-xs text-[var(--color-duo-hare)]">
                        凭证规则：照片每张算 1 条、文字说明算 1 条，交验至少需要 2 条。照片自动压缩随提交存证，下单人将用真图做 AI 初检比对。
                      </p>
                      {!onlineOnlyShow && (
                        <label className="mt-2 flex min-h-[44px] cursor-pointer items-start gap-2 rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2 text-sm leading-6 text-[var(--color-duo-eel)]" data-testid={`cleanup-selfcheck-${m.id}`}>
                          <input
                            type="checkbox"
                            data-testid={`cleanup-selfcheck-input-${m.id}`}
                            className="mt-1 size-5 shrink-0 accent-[var(--color-duo-green)]"
                            checked={cleanupConfirmed[m.id] === true}
                            onChange={(e) => setCleanupConfirmed((prev) => ({ ...prev, [m.id]: e.target.checked }))}
                          />
                          <span>
                            <Sparkles className="mr-1 inline size-4" aria-hidden="true" />现场收尾整洁已恢复原貌：我已打扫收尾、清理垃圾并恢复整洁，请再补一张「收尾整洁对比照」随照片上传（合同默认要求；未清理干净买家可退回整改重清）。
                          </span>
                        </label>
                      )}
                      {fulfillErrs[m.id] && (
                        <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
                          {fulfillErrs[m.id]}
                        </p>
                      )}
                      {/* 模块10 交验前预检结果（只读自检，不落正式验收状态） */}
                      {inspectResults[m.id] && (
                        <div className="mt-2 rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2.5 text-xs leading-5 text-[var(--color-duo-blue-ink)]" data-testid="proof-precheck-result">
                          <p className="font-bold">预检结论：{inspectResults[m.id].verdictHint}</p>
                          {(inspectResults[m.id].riskPoints ?? []).length > 0 && (
                            <ul className="mt-1 space-y-0.5 font-bold text-amber-800">
                              {(inspectResults[m.id].riskPoints ?? []).map((r, i) => (
                                <li key={i} className="flex items-start gap-1"><TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />{r}</li>
                              ))}
                            </ul>
                          )}
                          {(inspectResults[m.id].matchedPoints ?? []).length > 0 && (
                            <ul className="mt-1 space-y-0.5">
                              {(inspectResults[m.id].matchedPoints ?? []).map((r, i) => (
                                <li key={i}>✓ {r}</li>
                              ))}
                            </ul>
                          )}
                          {inspectResults[m.id].degraded && (
                            <p className="mt-1 text-[var(--color-duo-wolf)]">AI 预检降级：请对照上方凭证规则（至少 2 条、照片清晰）自查后再提交。</p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
                {isCustomer && m.status === "SUBMITTED" && (
                  <div className="mt-2">
                    <div className="flex flex-wrap gap-2">
                      <button onClick={() => askRelease(m)} disabled={busy === `release-${m.id}`} className={primaryBtn}>
                        {busy === `release-${m.id}` ? "放款中…" : "确认验收并放款本期"}
                      </button>
                      <button
                        onClick={() => void inspectMilestone(m)}
                        disabled={inspectBusyId === m.id}
                        className={`${ghostBtn} border-[var(--color-duo-blue)] text-[var(--color-duo-blue-ink)]`}
                      >
                        {inspectBusyId === m.id ? "AI 初检中…" : (<span className="inline-flex items-center gap-1"><Sparkles className="size-4" aria-hidden="true" />AI 帮我看一眼凭证</span>)}
                      </button>
                      <button
                        onClick={() => { setRevisionTarget(m); setRevisionText(""); }}
                        disabled={revisionBusy}
                        data-testid="revision-btn"
                        className="inline-flex min-h-[44px] items-center rounded-full border border-amber-400 bg-white px-4 py-1.5 text-sm font-bold text-amber-800 hover:bg-amber-50 disabled:opacity-50"
                      >
                        退回补充 / 要求整改
                      </button>
                    </div>
                    {inspectResults[m.id] && (
                      <div className="duo-rise mt-2 rounded-2xl bg-[var(--color-duo-blue-mist)] px-4 py-3 text-sm leading-6 text-[var(--color-duo-blue-ink)]" data-testid="inspect-panel">
                        <p className="font-bold">
                          <Bot className="mr-1 inline size-4" aria-hidden="true" />AI 初检参考：{inspectResults[m.id].verdictHint || "已生成核对清单"}
                          {inspectResults[m.id].degraded ? "（降级模式）" : ""}
                        </p>
                        {(inspectResults[m.id].usedStoredImages || (inspectResults[m.id].imageCount ?? 0) > 0) && (
                          <p className="text-xs">
                            <Camera className="mr-1 inline size-3.5" aria-hidden="true" />已用本期真实完工图 ×{inspectResults[m.id].imageCount ?? 0} 做多模态比对
                          </p>
                        )}
                        {(inspectResults[m.id].matchedPoints ?? []).length > 0 && (
                          <ul className="mt-1 list-disc pl-5">
                            {(inspectResults[m.id].matchedPoints ?? []).map((p, pi) => (
                              <li key={`match-${pi}-${p}`}>
                                <span className="text-[var(--color-duo-green-ink)]">✓ 符合：</span>
                                {p}
                              </li>
                            ))}
                          </ul>
                        )}
                        {(inspectResults[m.id].riskPoints ?? []).length > 0 && (
                          <ul className="mt-1 list-disc pl-5">
                            {(inspectResults[m.id].riskPoints ?? []).map((p, pi) => (
                              <li key={`risk-${pi}-${p}`}>
                                <span className="text-amber-700">⚠️ 请重点核对：</span>
                                {p}
                              </li>
                            ))}
                          </ul>
                        )}
                        {inspectResults[m.id].acceptanceStandard && (
                          <p className="mt-1 text-xs">本期标准：{inspectResults[m.id].acceptanceStandard}</p>
                        )}
                        <p className="mt-1 text-xs">
                          初检仅供参考，不会自动放款——请亲自核对凭证后点「确认验收并放款本期」。
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* 批15 RideCheck：超时未完工探询横幅（一键报平安复位，与 cron 扫描同口径） */}
          {rideOverdue && !rideChecked && (
            <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4" data-testid="ridecheck-banner" role="status">
              <p className="flex items-center gap-1.5 text-sm font-bold text-amber-900"><ShieldCheck className="size-4" aria-hidden="true" />安全探询：请问目前一切平安吗？</p>
              <p className="mt-1 text-xs leading-5 text-amber-800">
                本次服务已超过预计结束时间且暂无新的报平安记录。若一切平安请点下方复位；若遇险情可用上方守护条一键 SOS 或拨打 110。
              </p>
              <button
                type="button"
                data-testid="ridecheck-checkin-btn"
                onClick={() => {
                  void (async () => {
                    try {
                      await fetch("/api/guard/breadcrumb", {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ demandId: contract.demand_id, checkin: true }),
                      });
                    } catch {
                      /* 复位上报失败仍收起横幅（守护条可再报） */
                    }
                    setRideChecked(true);
                  })();
                }}
                className="mt-2 inline-flex min-h-[44px] items-center rounded-full bg-amber-500 px-4 text-sm font-bold text-white shadow-sm active:scale-[0.98]"
              >
                我一切平安 · 报平安复位
              </button>
            </div>
          )}

          {/* 4B 原生安全守护 SOS：真实报警链（冻结/值班/存证），二次确认后发送 */}
          <div className="rounded-2xl border border-red-200 bg-red-50 p-4">
            <h3 className="text-sm font-semibold text-red-800">安全守护</h3>
            <p className="mt-1 text-xs leading-5 text-red-700">
              服务进行中遇到人身安全威胁时，可一键触发 SOS：平台值班将立即收到报警，相关订单将被冻结并留存证据。
            </p>
            <button
              onClick={askSos}
              disabled={sosSent || busy === "sos"}
              className="mt-3 inline-flex min-h-[44px] items-center rounded-full bg-red-600 px-5 py-2 text-sm font-bold text-white hover:bg-red-700 disabled:opacity-50"
            >
              {sosSent ? "SOS 已发出 · 平台处理中" : busy === "sos" ? "发送中…" : "紧急 SOS 求助"}
            </button>
            {sosSent && (
              <button
                type="button"
                data-testid="sos-resolve-btn"
                onClick={() => void act("sos-resolve", async () => {
                  const r = await postJson("/api/sos/resolve", { protocolId: demandProtocolId || undefined });
                  if (r.ok) {
                    setSosSent(false);
                    setSosCardText(null);
                  }
                  return r.ok ? { ok: true, msg: "警报已解除，订单流转恢复" } : { ok: false, msg: `解除失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
                })}
                className="mt-2 inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-4 py-1.5 text-sm font-bold text-[var(--color-duo-eel)] hover:bg-[var(--color-duo-polar)]"
              >
                我已确认安全 · 解除警报
              </button>
            )}
            {sosSent && <SafetyHotlines />}
            {sosSent && sosCardText && (
              <div className="mt-3 rounded-xl bg-white p-3" data-testid="sos-card">
                <p className="text-xs font-bold text-red-800">亲友短信未自动送达时，请复制下面这条求助信息手动发出：</p>
                <p className="mt-1 break-words text-xs leading-5 text-[var(--color-duo-eel)]">{sosCardText}</p>
                <button
                  type="button"
                  data-testid="sos-card-copy"
                  onClick={() => void navigator.clipboard?.writeText(sosCardText).catch(() => {})}
                  className="mt-2 inline-flex min-h-[36px] items-center rounded-full bg-red-600 px-3 text-xs font-bold text-white active:scale-[0.98]"
                >
                  复制求助短信
                </button>
              </div>
            )}
          </div>

          <div className="rounded-2xl bg-[var(--color-duo-polar)] p-4">
            <h3 className="text-sm font-semibold text-[var(--color-duo-eel)]">取消订单</h3>
            <p className="mt-1 text-xs leading-5 text-[var(--color-duo-wolf)]">付款前可由下单人按统一规则取消；服务争议统一在「安全与售后」页签的争议中心发起，平台按证据与协议裁决。</p>
            {isCustomer && (
              <button onClick={askCancel} disabled={busy === "cancel-demand"} className={ghostBtn}>
                {busy === "cancel-demand" ? "处理中…" : "按统一规则取消需求"}
              </button>
            )}
          </div>
        </section>
      )}
      </div>
    </>
  );
}
