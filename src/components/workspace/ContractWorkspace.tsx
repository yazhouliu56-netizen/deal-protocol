"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useParams } from "next/navigation";
import { useSession } from "@/components/SessionProvider";
import ConfirmDialog from "./ConfirmDialog";
import RevisionScopeHint from "./RevisionScopeHint";
import { LightboxShell } from "@/components/shared/ModalShell";
import ContractChatPanel from "./ContractChatPanel";
import TrustProfileModal from "./TrustProfileModal";
import { ContractSkeleton } from "./Skeletons";
import { useVoiceConversation } from "@/adapters/ai/voice/useVoiceConversation";
import { useGeminiLiveSession } from "@/lib/live/useGeminiLiveSession";
import { buildRefundGroups } from "@/lib/contract/refund-display";
import { isEldercareCompanionOrder } from "@/base/contracts/eldercare-arrival";
import type { NegotiatePatchDelta } from "@/base/live/tools";
import ContractHeader from "./ContractHeader";
import ContractProtocolPanel from "./ContractProtocolPanel";
import ContractFulfillPanel from "./ContractFulfillPanel";
import ContractSafetyPanel from "./ContractSafetyPanel";
import { useContractData } from "./useContractData";
import { useContractActions } from "./useContractActions";
import { deriveContractDerived } from "./contract-derived";
import { toDatetimeLocalValue, ContractBagContext, type ContractBag, type ContractRow, type InspectHint, type MilestoneRow, type ReviewInfo, type SplitRow, type TermsShape } from "./contract-workspace-shared";
import FamilyContractSafeView from "./FamilyContractSafeView";
import EldercareArrivalHealthCard from "./EldercareArrivalHealthCard";

export default function ContractWorkspace() {
  const params = useParams();
  const contractId = String(params?.id ?? "");
  const { user } = useSession();
  const voice = useVoiceConversation();

  // 5B 语音输入意见：说话转文字追加进补充约定，随后可一键 AI 润色。
  const toggleNegVoice = () => {
    if (voice.listening) {
      voice.stopListening();
      return;
    }
    voice.stopSpeaking();
    void voice.startListening({
      onText: (t) => {
        setPolishMsg("");
        setNegNotes((prev) => (prev.trim() ? `${prev.trim()} ${t}` : t));
      },
      onInterim: (t) => setPolishMsg(`正在听：${t}`),
      onError: (m) => setPolishMsg(m),
    });
  };
  const [contract, setContract] = useState<ContractRow | null>(null);
  const [demandStatus, setDemandStatus] = useState<string | null>(null);
  const [demandProtocolId, setDemandProtocolId] = useState<string | null>(null);
  const [sosSent, setSosSent] = useState(false);
  const [rideChecked, setRideChecked] = useState(false);
  // 22B 合同页四 Tab：服务与验收 / 协议与补充项目质保 / 双方沟通 / 安全与售后（纯展示分流，状态机不变）
  // 默认页签按 fund 派生（PENDING→协议、HELD→服务、已结案→安全售后），用户点击后 override 接管
  const [tabOverride, setTabOverride] = useState<"fulfill" | "protocol" | "chat" | "safety" | null>(null);
  const [chatUnread, setChatUnread] = useState(0);
  // 批18 买家轻 ETA：只读服务端档位结果（永不含坐标），在途时 30s 轮询
  const [etaInfo, setEtaInfo] = useState<{
    steps: Array<{ key: string; label: string; state: string; detail?: string }>;
    distanceBandLabel: string | null;
    etaMinutes: number | null;
    etaClock: string | null;
  } | null>(null);
  // 批19B 服务方 SOP 工具清单（首次打开 HELD 合同时服务端生成并缓存进 terms）+ 补充项目单列表/表单态
  const [sopGuide, setSopGuide] = useState<{ tools: string[]; steps: string[]; tips: string[]; source?: string } | null>(null);
  const [sopChecked, setSopChecked] = useState<Record<string, boolean>>({});
  // 全站重整第2B批增项收归 ContractAddendumPanel（父页只留挂载）；批18 ETA 顶部就地派生只读同一数据源
  const etaFundStatus = contract?.fund_status ?? "";
  const etaIsCustomer = !!user && contract?.customer_id === user.id;
  useEffect(() => {
    if (etaFundStatus !== "HELD" || onlineOnlyShow || !etaIsCustomer) return;
    let cancelled = false;
    const pull = async () => {
      try {
        const r = await fetch(`/api/contracts/${contractId}/eta`);
        const j = (await r.json().catch(() => null)) as typeof etaInfo;
        if (!cancelled && r.ok && j) setEtaInfo(j);
      } catch {
        /* ETA 拉取失败不阻断服务条 */
      }
    };
    queueMicrotask(() => {
      void pull();
    });
    const timer = setInterval(() => {
      void pull();
    }, 30000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contractId, etaFundStatus, etaIsCustomer]);

  // 批19B SOP 与补充项目列表拉取（合同加载且当事方时）
  const sopFundStatus = contract?.fund_status ?? "";
  const sopIsProvider = !!user && contract?.provider_id === user.id;
  const sopIsParty = !!user && (contract?.provider_id === user.id || contract?.customer_id === user.id);
  useEffect(() => {
    if (!contractId || !sopIsParty) return;
    let cancelled = false;
    if (sopIsProvider && sopFundStatus === "HELD") {
      void fetch(`/api/contracts/${contractId}/provider-sop`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { guide?: { tools: string[]; steps: string[]; tips: string[]; source?: string } } | null) => {
          if (!cancelled && j?.guide) setSopGuide(j.guide);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [contractId, sopIsParty, sopIsProvider, sopFundStatus]);
  // 批15：短信未真实递达亲友时的标准求助卡片（手动复制发出）
  const [sosCardText, setSosCardText] = useState<string | null>(null);
  const [demandTitle, setDemandTitle] = useState("");
  const [milestones, setMilestones] = useState<MilestoneRow[]>([]);
  // 批15 信息迷雾：仅本人回执（对方星级/评语永不下发本页；回复在匿名墙完成）
  const [reviewInfo, setReviewInfo] = useState<ReviewInfo>({ myRating: null, peerSubmitted: false, onWall: false, peerReplyOnMine: null });
  // 模块7 双盲：我的评价状态（none 未评 / blind 已评待对方 / done 双方已齐·已入匿名池）
  const [myReviewState, setMyReviewState] = useState<"none" | "blind" | "done">("none");
  // 批19A 评价冷静期：服务端下发解锁时刻，前端渲染挡箭牌提示（未到点评价按钮不渲染）
  const [reviewUnlockAt, setReviewUnlockAt] = useState<string | null>(null);
  // 冷静期激活态由 loadAll/submitReview 在异步上下文算好写入（渲染期禁调 Date.now 的纯度规则）
  const [reviewCooldown, setReviewCooldown] = useState(false);
  // 批19A 子女把关链接（生成后在本页展示只读链接，家人免登录核对）
  const [familySharePath, setFamilySharePath] = useState("");
  const [splits, setSplits] = useState<SplitRow[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [trustUserId, setTrustUserId] = useState<string | null>(null);
  // 模块2 服务地址（精确门牌仅合同双方可见，大厅永不下发）
  const [exactAddressShow, setExactAddressShow] = useState<string | null>(null);
  const [onlineOnlyShow, setOnlineOnlyShow] = useState(false);
  // 批15：脱敏商圈展示 + 门牌隐藏态 + 黑名单（驱动锁聊计算）
  const [publicAreaShow, setPublicAreaShow] = useState<string | null>(null);
  const [addressHidden, setAddressHidden] = useState(false);
  const [blockedIds, setBlockedIds] = useState<string[]>([]);
  // 模块4 平台暂存电子凭证 + 可用通道
  const [escrowReceipt, setEscrowReceipt] = useState<{ channel: string | null; amount: number | null; provider_payment_id: string | null; created_at: string } | null>(null);
  // 模块5 到场核验 + 原图画廊 + 退回整改
  const [arrivalConfirmedAt, setArrivalConfirmedAt] = useState<string | null>(null);
  const [arrivalCodeShow, setArrivalCodeShow] = useState<string | null>(null);
  const [arrivalDistanceM, setArrivalDistanceM] = useState<number | null>(null);
  const [arrivalCodeInput, setArrivalCodeInput] = useState("");
  const [elderHealth, setElderHealth] = useState<{ confirmed: boolean; photoUrl: string | null }>({ confirmed: false, photoUrl: null });
  const [proofGallery, setProofGallery] = useState<Record<string, { images: string[]; description: string }>>({});
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [revisionTarget, setRevisionTarget] = useState<MilestoneRow | null>(null);
  const [revisionText, setRevisionText] = useState("");
  const [revisionBusy, setRevisionBusy] = useState(false);
  const [payChannels, setPayChannels] = useState<Array<{ channel: string; label: string }>>([]);
  // 批20 D：比例免服务费券预读 + 豁免卡可用性（收银台/取消勾选；只读不消费）
  const [feeWaiverPreview, setFeeWaiverPreview] = useState<{
    available: boolean; discountPct: number | null; estimatedDiscountYuan: number | null;
    waiverCardAvailable: boolean; isDirectContract: boolean;
  } | null>(null);
  const [feeWaiverOn, setFeeWaiverOn] = useState(true);
  const [cancelWaiverOn, setCancelWaiverOn] = useState(true);
  // 批12 行前改期 + 已结算收藏/复约
  // 批13：改期面板开窗/时间/原因状态已收归 ContractReschedulePanel
  // 批13：收藏切换状态已收归 ContractSettledActions
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState("");
  const [confirmState, setConfirmState] = useState<{
    title: string;
    body: ReactNode;
    confirmLabel: string;
    danger?: boolean;
    action: () => void;
  } | null>(null);
  // 水合安全：初值恒 0（两端一致），真实时钟由下方 effect 挂载后注入，杜绝首帧 Date 分叉。
  const [nowMs, setNowMs] = useState(0);
  const [showNegotiate, setShowNegotiate] = useState(false);
  // 6 批：法律全文默认折叠；AI 初检结果按里程碑分存（仅展示参考，绝不自动放款）。
  const [showFullDoc, setShowFullDoc] = useState(false);
  const [inspectBusyId, setInspectBusyId] = useState("");
  const [inspectResults, setInspectResults] = useState<Record<string, InspectHint>>({});
  const [negAmount, setNegAmount] = useState("");
  const [negStartsAt, setNegStartsAt] = useState("");
  const [negNotes, setNegNotes] = useState("");
  const [negReason, setNegReason] = useState("");
  const [polishBusy, setPolishBusy] = useState(false);
  const [polishMsg, setPolishMsg] = useState("");
  const [negStages, setNegStages] = useState<Array<{ title: string; weightPct: number; acceptance: string }>>([]);
  const [negErr, setNegErr] = useState("");
  // 8A：旧「完工凭证 1/2」双文本框已并入分期卡统一凭证规则（照片×N + 说明），状态退役。
  const [submitNotes, setSubmitNotes] = useState<Record<string, string>>({});
  // 批19A 线下收尾整洁自检（按分期行记录，勾选后随交验存证描述留痕）
  const [cleanupConfirmed, setCleanupConfirmed] = useState<Record<string, boolean>>({});
  // 7B 服务方交验真图（按里程碑分存的压缩 dataURL，提交时随存证上行）
  const [proofImages, setProofImages] = useState<Record<string, string[]>>({});
  const [fulfillErrs, setFulfillErrs] = useState<Record<string, string>>({});
  const [liveNegLine, setLiveNegLine] = useState<string | null>(null);
  const [myRating, setMyRating] = useState(5);
  // 批18 三维分项（守时守约/专业技能/规范整洁）：点主星时快捷跟随，可单独微调
  const [reviewDims, setReviewDims] = useState<{ punctuality: number | null; professionalism: number | null; cleanliness: number | null }>({
    punctuality: null,
    professionalism: null,
    cleanliness: null,
  });
  const [myComment, setMyComment] = useState("");
  const [myPrivateNote, setMyPrivateNote] = useState("");
  const terms: TermsShape = useMemo(() => {
    try { return contract?.terms ? (JSON.parse(contract.terms) as TermsShape) : {}; } catch { return {}; }
  }, [contract]);
  const isEldercare = isEldercareCompanionOrder({ title: demandTitle, category: terms.title });
  // 7B 协商 Live 口述：口述增量自动回填微调表单（金额/时间/分期/条款/理由），人核对后才提交。
  const applyNegotiatePatch = useCallback((patch: NegotiatePatchDelta) => {
    const filled: string[] = [];
    if (patch.amountYuan) {
      setNegAmount(String(patch.amountYuan));
      filled.push("金额");
    }
    if (patch.startsAtISO) {
      const local = toDatetimeLocalValue(patch.startsAtISO);
      if (local) {
        setNegStartsAt(local);
        filled.push("时间");
      }
    } else if (patch.timeText) {
      filled.push(`时间说法「${patch.timeText}」请在时间框手动确认`);
    }
    if (patch.stages && patch.stages.length > 0) {
      setNegStages(patch.stages.map((s) => ({ title: s.title, weightPct: s.weightPct, acceptance: s.acceptance })));
      filled.push("分期");
    }
    if (patch.notes) {
      setNegNotes(patch.notes);
      filled.push("条款");
    }
    if (patch.reason) {
      setNegReason(patch.reason);
      filled.push("理由");
    }
    if (filled.length > 0) {
      setPolishMsg(`AI 已自动填好${filled.join("、")}，请核对后提交修改（不对可直接改）。`);
    }
  }, []);

  const liveNeg = useGeminiLiveSession({
    mode: "negotiate",
    idleTimeoutMs: 120_000,
    getDraftSnapshot: () => ({
      category: terms.title || demandTitle || undefined,
      budgetYuan: terms.amountYuan ?? contract?.amount ?? undefined,
    }),
    onNegotiate: applyNegotiatePatch,
    onInputTranscript: (text, final) => {
      if (final) setNegNotes((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
    },
    onOutputTranscript: (text) => setLiveNegLine(text),
    onError: (m) => setPolishMsg(m),
  });
  const liveNegActive = liveNeg.state !== "idle" && liveNeg.state !== "closed";
  const liveNegConnected =
    liveNeg.state === "connected" || liveNeg.state === "listening" || liveNeg.state === "speaking";

  const { loadAll, familyView } = useContractData({
    contractId, contract, milestones, setContract, setDemandStatus, setDemandTitle, setDemandProtocolId, setErr, setLoading, setMilestones, setNames, setReviewInfo, setSplits, setExactAddressShow, setPublicAreaShow, setAddressHidden, setBlockedIds, setOnlineOnlyShow, setEscrowReceipt, setArrivalConfirmedAt, setArrivalCodeShow, setArrivalDistanceM, setMyReviewState, setReviewUnlockAt, setReviewCooldown, setProofGallery, setFeeWaiverPreview, setNowMs,
  });

  const isCustomer = !!user && contract?.customer_id === user.id;
  const isProvider = !!user && contract?.provider_id === user.id;
  const isParty = isCustomer || isProvider;
  const isDev = process.env.NODE_ENV !== "production";
  // 22A 环境感知支付通道：仅明确配置 mock、或非生产环境未配置时按本地测试通道口径；生产未配置时显式提示联系配置
  const payChannelCfg = process.env.NEXT_PUBLIC_PAYMENT_CHANNEL;
  const isProdEnv = process.env.NODE_ENV === "production";
  const isMockPay = payChannelCfg === "mock" || (!isProdEnv && !payChannelCfg);
  const payConfigMissing = isProdEnv && !payChannelCfg;
  const amountLabel = String(terms.amountYuan ?? contract?.amount ?? "");
  // 8A 退款人话分组（与 calcContractRefund 同源折算本单金额）。
  const refundGroups = buildRefundGroups(
    terms.refundRules,
    Number(terms.amountYuan ?? contract?.amount ?? 0) || undefined,
  );
  const deadlineMs = contract?.payment_deadline ? Date.parse(contract.payment_deadline) : null;

  // 模块5：纯线上单免出发/到场，直接 ASSIGNED→STARTED 办理
  const nextAdvance: Record<string, string> = onlineOnlyShow
    ? {
        ASSIGNED: "STARTED",
        STARTED: "COMPLETED",
      }
    : {
        ASSIGNED: "DEPARTED",
        DEPARTED: "ARRIVED",
        ARRIVED: "STARTED",
        STARTED: "COMPLETED",
      };
  const advanceLabel: Record<string, string> = {
    DEPARTED: "我已出发",
    ARRIVED: "我已到达现场",
    STARTED: onlineOnlyShow ? "开始办理" : "开始服务",
    COMPLETED: "申报完工",
  };
  const nextStatus = demandStatus ? nextAdvance[demandStatus] : undefined;

  const { act, postJson, submitReschedule, respondReschedule, openNegotiate, submitNegotiate, polishNotes, doConfirm, doPay, doDevExpire, advance, submitMilestone, pickProofImages, submitRevision, releaseMilestone, inspectMilestone, cancelDemand, submitReview, askPay, askRelease, askReject, askCancel, doWithdraw, askWithdraw, doConfirmArrival, askBlockOther, doSos, askSos } = useContractActions({
    contractId, contract, terms, demandTitle, amountLabel, isCustomer, isProvider, isMockPay, payConfigMissing, isEldercare, nextStatus, elderHealth, arrivalCodeInput, milestones, submitNotes, proofImages, cleanupConfirmed, revisionTarget, revisionText, setRevisionBusy, setRevisionTarget, setRevisionText, setFulfillErrs, setProofImages, setInspectBusyId, setInspectResults, feeWaiverOn, feeWaiverPreview, setFeeWaiverOn, cancelWaiverOn, setCancelWaiverOn, payChannels, setPayChannels, setConfirmState, setErr, setBusy, setSosSent, setSosCardText, demandProtocolId, myRating, reviewDims, myComment, myPrivateNote, setMyPrivateNote, setReviewUnlockAt, setReviewCooldown, negAmount, negStartsAt, negNotes, negReason, negStages, setNegAmount, setNegStartsAt, setNegNotes, setNegReason, setNegStages, setNegErr, setShowNegotiate, setPolishMsg, setPolishBusy, loadAll,
  });

  if (loading) return <ContractSkeleton />;
  // 第2-1A刀：RLS 拦下直查但家属读口放行时，渲染干净安心视图（零聊天/门牌泄漏面）。
  if (!contract && familyView) return <FamilyContractSafeView contractId={contractId} view={familyView} />;
  if (!contract) {
    return (
      <div className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-800">{err || "合同不存在。"}</div>
    );
  }

  const derived = deriveContractDerived({
    contract, terms, userId: user?.id, isCustomer, isProvider,
    demandStatus, milestones, myReviewState, reviewInfo,
    reviewCooldown, reviewUnlockAt, blockedIds, tabOverride, setTabOverride,
  });
  const { chatLocked, blockedEither, activeTab } = derived;

  const bag: ContractBag = {
    ...derived,
    contract, setContract, demandStatus, setDemandStatus, demandProtocolId, setDemandProtocolId, sosSent, setSosSent, rideChecked, setRideChecked, tabOverride, setTabOverride, chatUnread, setChatUnread, etaInfo, setEtaInfo, sopGuide, setSopGuide, sopChecked, setSopChecked, sosCardText, setSosCardText, demandTitle, setDemandTitle, milestones, setMilestones, reviewInfo, setReviewInfo, myReviewState, setMyReviewState, reviewUnlockAt, setReviewUnlockAt, reviewCooldown, setReviewCooldown, familySharePath, setFamilySharePath, splits, setSplits, names, setNames, trustUserId, setTrustUserId, exactAddressShow, setExactAddressShow, onlineOnlyShow, setOnlineOnlyShow, publicAreaShow, setPublicAreaShow, addressHidden, setAddressHidden, blockedIds, setBlockedIds, escrowReceipt, setEscrowReceipt, arrivalConfirmedAt, setArrivalConfirmedAt, arrivalCodeShow, setArrivalCodeShow, arrivalDistanceM, setArrivalDistanceM, arrivalCodeInput, setArrivalCodeInput, elderHealth, setElderHealth, proofGallery, setProofGallery, lightboxUrl, setLightboxUrl, revisionTarget, setRevisionTarget, revisionText, setRevisionText, revisionBusy, setRevisionBusy, payChannels, setPayChannels, feeWaiverPreview, setFeeWaiverPreview, feeWaiverOn, setFeeWaiverOn, cancelWaiverOn, setCancelWaiverOn, loading, setLoading, err, setErr, busy, setBusy, confirmState, setConfirmState, nowMs, setNowMs, showNegotiate, setShowNegotiate, showFullDoc, setShowFullDoc, inspectBusyId, setInspectBusyId, inspectResults, setInspectResults, negAmount, setNegAmount, negStartsAt, setNegStartsAt, negNotes, setNegNotes, negReason, setNegReason, polishBusy, setPolishBusy, polishMsg, setPolishMsg, negStages, setNegStages, negErr, setNegErr, submitNotes, setSubmitNotes, cleanupConfirmed, setCleanupConfirmed, proofImages, setProofImages, fulfillErrs, setFulfillErrs, liveNegLine, setLiveNegLine, myRating, setMyRating, reviewDims, setReviewDims, myComment, setMyComment, myPrivateNote, setMyPrivateNote, contractId, user, voice, liveNeg, liveNegActive, liveNegConnected, toggleNegVoice, applyNegotiatePatch, loadAll, terms, isEldercare, isCustomer, isProvider, isParty, isDev, isMockPay, payConfigMissing, amountLabel, refundGroups, deadlineMs, nextAdvance, advanceLabel, nextStatus, act, postJson, submitReschedule, respondReschedule, openNegotiate, submitNegotiate, polishNotes, doConfirm, doPay, doDevExpire, advance, submitMilestone, pickProofImages, submitRevision, releaseMilestone, inspectMilestone, cancelDemand, submitReview, askPay, askRelease, askReject, askCancel, doWithdraw, askWithdraw, doConfirmArrival, askBlockOther, doSos, askSos,
  };

  return (
    <ContractBagContext.Provider value={bag}>
    <div className="space-y-6">
      <ContractHeader />
      {terms.eldercareArrivalHealth && (<EldercareArrivalHealthCard contractId={contractId} health={terms.eldercareArrivalHealth} canAck={isCustomer} />)}

      {activeTab === "protocol" && <ContractProtocolPanel />}

      {activeTab === "fulfill" && <ContractFulfillPanel />}

      {isParty && (
              <div data-testid="contract-tab-panel-chat" className={activeTab === "chat" ? "" : "hidden"}>
                <ContractChatPanel
                  contractId={contractId}
                  myRole={isProvider ? "provider" : "customer"}
                  locked={chatLocked}
                  lockReason={blockedEither ? "你们已互相拉黑，沟通室已关闭" : "合同已结案满 48 小时，沟通室转为只读存档"}
                  onUnreadChange={setChatUnread}
                />
              </div>
            )}
                {/* 模块5 退回整改确认（填写具体意见后提交） */}
                <ConfirmDialog
                  open={revisionTarget !== null}
                  title="退回补充 / 要求整改"
                  confirmLabel="确认退回整改"
                  busy={revisionBusy}
                  onCancel={() => setRevisionTarget(null)}
                  onConfirm={() => void submitRevision()}
                  body={
                    <div className="space-y-2">
                      <p>把小瑕疵写清楚退回给师傅修改（不用升级争议）：本期将回到待重交、自动放款倒计时暂停清除，师傅修改后重新提交验收。</p>
                      <textarea
                        aria-label="整改意见"
                        data-testid="revision-comment-input"
                        value={revisionText}
                        onChange={(e) => setRevisionText(e.target.value)}
                        placeholder="例如：厨房水槽下方接口还有渗水，请重新缠生料带并拍照确认"
                        rows={3}
                        className="w-full rounded-2xl border border-[var(--color-duo-swan)] bg-white px-3 py-2 text-base text-[var(--color-duo-eel)] outline-none focus:border-[var(--color-duo-blue)]"
                      />
                      <RevisionScopeHint contractId={contractId} comment={revisionText} scopeSummary={[terms.title || demandTitle, revisionTarget?.title].filter(Boolean).join(" ")} />
                    </div>
                  }
                />
                {/* 模块5 原图灯箱（批14 收编 LightboxShell） */}
                <LightboxShell open={!!lightboxUrl} onClose={() => setLightboxUrl(null)} label="完工照片大图" testId="proof-lightbox">
                  {lightboxUrl && (
                    <>
                      {/* eslint-disable-next-line @next/next/no-img-element -- 存证真图 dataURL */}
                      <img src={lightboxUrl} alt="完工照片大图" className="max-h-[88dvh] max-w-full rounded-2xl object-contain shadow-2xl" />
                    </>
                  )}
                </LightboxShell>
                <TrustProfileModal userId={trustUserId} onClose={() => setTrustUserId(null)} />

      {activeTab === "safety" && <ContractSafetyPanel />}

      <ConfirmDialog
              open={confirmState !== null}
              title={confirmState?.title ?? ""}
              body={confirmState?.body}
              confirmLabel={confirmState?.confirmLabel ?? "确认"}
              danger={confirmState?.danger}
              busy={!!busy}
              onConfirm={() => {
                const a = confirmState?.action;
                setConfirmState(null);
                a?.();
              }}
              onCancel={() => setConfirmState(null)}
            />
    </div>
    </ContractBagContext.Provider>
  );
}
