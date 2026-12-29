"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useSession } from "@/components/SessionProvider";
import { getBrowserSupabase } from "@/lib/supabase-browser";
import {
  DEMAND_STATUS_LABELS,
  FUND_STATUS_LABELS,
  MILESTONE_LABELS,
  NEGOTIATION_LABELS,
  formatCountdown,
  formatDiffValue,
  diffStageRows,
  UNKNOWN_STATUS_LABEL,
  payActionLabel,
} from "./status-labels";
import ConfirmDialog from "./ConfirmDialog";
import { formatYuan } from "@/lib/format";
import { isChatLocked, isRideOverdue } from "@/lib/safety/policy";
import { Bot, Camera, CircleCheck, FileText, Handshake, MapPin, MessagesSquare, Mic, Monitor, Phone, PhoneOff, Receipt, ShieldCheck, Sparkles, TriangleAlert, Users, Wrench } from "lucide-react";
import { LightboxShell } from "@/components/shared/ModalShell";
import ContractReschedulePanel from "./ContractReschedulePanel";
import Batch21ContractPanel from "./Batch21ContractPanel"; import EldercareArrivalHealthCheck from "./EldercareArrivalHealthCheck";
import { ContractEscrowReceipt, ContractSettledActions, ContractWarrantyPanel } from "./ContractSettledPanels"; import FamilyProxyPayBanner from "./FamilyProxyPayBanner"; import RevisionScopeHint, { RevisionScopeAdviceNote } from "./RevisionScopeHint";
import { useVoiceConversation } from "@/adapters/ai/voice/useVoiceConversation";
import { useGeminiLiveSession } from "@/lib/live/useGeminiLiveSession";
import { downscalePhotoToDataUrl } from "@/lib/photo";
import { buildRefundGroups } from "@/lib/contract/refund-display";
import { checkTextsCompliance, COMPLIANCE_MESSAGE } from "@/base/safe/content-compliance"; import { isEldercareCompanionOrder } from "@/base/contracts/eldercare-arrival";
import type { NegotiatePatchDelta } from "@/base/live/tools";
import LiveCallDock from "./LiveCallDock";
import DisputeCenter from "./DisputeCenter";
import ContractChatPanel from "./ContractChatPanel";
import TrustProfileModal from "./TrustProfileModal";
import GuardStrip, { SafetyHotlines } from "@/components/guard/GuardStrip";
import { WebGeoSrc } from "@/adapters/geo/geoAdapter";
import { snapshotGeoTrail } from "@/adapters/device/geo-tracker";
import { audioVaultCount } from "@/adapters/device/audio-recorder";
import { useRealtimeSync } from "@/lib/realtime/useRealtimeSync";
import { ContractSkeleton } from "./Skeletons";

interface ContractRow {
  id: string;
  demand_id: string | null;
  customer_id: string | null;
  provider_id: string | null;
  protocol_id: string | null;
  ammo_id: string | null;
  fund_status: string | null;
  service_stage?: number | null;
  dispute_status?: string | null;
  settled_at?: string | null;
  warranty_expires_at?: string | null;
  stage_entered_at?: string | null;
  updated_at?: string | null;
  negotiation_status: string | null;
  negotiation_round: number | null;
  terms_diff: Array<{ field: string; label: string; before: unknown; after: unknown; changeType: string }> | null;
  modify_reason: string | null;
  modified_by: string | null;
  amount: number | null;
  terms: string | null;
  contract_doc_markdown: string | null;
  payment_deadline: string | null;
  created_at?: string | null;
  agreed_by_customer_at?: string | null;
  agreed_by_provider_at?: string | null;
  reschedule_request?: { requestedBy?: string; newStartsAt?: string; reason?: string; requestedAt?: string; status?: string } | null;
  reschedule_count?: number | null;
  /** 批20：家庭归因/直签标志（徽标与禁补贴提示；缺席按普通单）。 */
  account_group_id?: string | null;
  is_direct_contract?: boolean | null;
}
interface MilestoneRow {
  id: string;
  title: string;
  amount: number;
  step_number: number;
  status: string;
  auto_confirm_at?: string | null;
  submitted_at?: string | null;
  revision_count?: number | null;
  revision_comment?: string | null;
}
/** 批15 信息迷雾：合同页只持有本人回执（对方内容永不下发本页）。 */
interface ReviewInfo {
  myRating: number | null;
  peerSubmitted: boolean;
  onWall: boolean;
  peerReplyOnMine: string | null;
}
interface SplitRow {
  id: number;
  receiver_type: string;
  split_amount: number;
  status: string | null;
}
interface TermsShape {
  materialMode?: string;
  inspectionFeeYuan?: number;
  topologyMode?: string;
  title?: string;
  amountYuan?: number;
  startsAt?: string | null;
  stages?: Array<{ title: string; weightPct: number; acceptance: string; amountYuan?: number }>;
  refundRules?: Array<Record<string, unknown>>;
  evidence?: Array<{ type: string; label: string; required: boolean }>;
  commission?: { platform: number; satisfactionHold?: number; commissionYuan?: number; effectiveRate?: number; capped?: boolean };
  /** 批20：家庭护航质保快照（+30 天加成与双倍保障标识）。 */
  householdWarrantyBonusDays?: number;
  householdMemberDoubleProtection?: boolean;
  /** 批21 纯线上快照：水印预览锁与免费修改轮次（建约写入）。 */
  isRemote?: boolean;
  maxFreeRevisions?: number;
  revisionsUsed?: number; revisionScopeAdvice?: { label?: string; rationale?: string[]; round?: number } | null;
  bizParams?: { onlineOnly?: boolean } | null;
  generatedBy?: string;
  arbitrationAgreement?: boolean;
  customNotes?: string | null;
  area?: string | null;
}

interface InspectHint {
  degraded?: boolean;
  verdictHint?: string;
  matchedPoints?: string[];
  riskPoints?: string[];
  acceptanceStandard?: string;
  hint?: string;
  usedStoredImages?: boolean;
  imageCount?: number;
}

/** ISO → datetime-local 输入值（本地时区口径，与 polish 自动回填共用）。 */
function toDatetimeLocalValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 安全 Markdown 渲染：先全量转义，再只放行自生成标签（标题/粗体/列表/段落）——无 XSS 面。 */
function renderMarkdownSafe(md: string): string {
  const inline = (t: string) => esc(t).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  let html = "";
  let inList = false;
  const closeList = () => {
    if (inList) {
      html += "</ul>";
      inList = false;
    }
  };
  for (const raw of md.split("\n")) {
    const line = raw.trim();
    if (!line) {
      closeList();
      continue;
    }
    if (line.startsWith("### ")) { closeList(); html += `<h3 class="mt-3 font-semibold">${inline(line.slice(4))}</h3>`; continue; }
    if (line.startsWith("## ")) { closeList(); html += `<h2 class="mt-4 text-base font-bold">${inline(line.slice(3))}</h2>`; continue; }
    if (line.startsWith("# ")) { closeList(); html += `<h1 class="text-lg font-bold">${inline(line.slice(2))}</h1>`; continue; }
    if (line.startsWith("- ") || line.startsWith("* ") || /^\d+\.\s/.test(line)) {
      if (!inList) { html += '<ul class="list-disc pl-5">'; inList = true; }
      html += `<li>${inline(line.replace(/^(-|\*|\d+\.)\s/, ""))}</li>`;
      continue;
    }
    closeList();
    html += `<p class="mt-1">${inline(line)}</p>`;
  }
  closeList();
  return html;
}

const inputCls =
  "w-full rounded-lg border border-[var(--color-duo-swan)] px-3 py-2 text-base focus:border-[var(--color-duo-blue)] focus:outline-none";
const primaryBtn =
  "inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--color-duo-green)] shadow-sm px-5 py-2 text-sm font-medium text-neutral-900 hover:brightness-105 disabled:opacity-50 active:scale-[0.98]";
const ghostBtn =
  "rounded-full border border-[var(--color-duo-swan)] bg-white px-4 py-1.5 text-sm min-h-[44px] inline-flex items-center text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)] disabled:opacity-50";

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
  const [addendums, setAddendums] = useState<Array<Record<string, unknown>>>([]);
  const [addLabor, setAddLabor] = useState("");
  const [addMaterial, setAddMaterial] = useState("");
  const [addReason, setAddReason] = useState("");
  const [addDamagePhotos, setAddDamagePhotos] = useState<string[]>([]);
  const [addReceiptPhotos, setAddReceiptPhotos] = useState<string[]>([]);
  // 批18 ETA 拉取：顶部就地派生（fund/isCustomer 的权威声明在下方渲染段，本处只读同一数据源）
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
    void fetch(`/api/contracts/${contractId}/addendums`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { addendums?: Array<Record<string, unknown>> } | null) => {
        if (!cancelled && Array.isArray(j?.addendums)) setAddendums(j.addendums);
      })
      .catch(() => {});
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
    try {
      return contract?.terms ? (JSON.parse(contract.terms) as TermsShape) : {};
    } catch {
      return {};
    }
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

  // 13B 合同级实时联动：对方操作后无需手动刷新（contracts/分期行/争议变更 → 本页增量重拉，含切后台补拉基线）。
  const loadAllRef = useRef<() => Promise<void>>(async () => {});
  useRealtimeSync({
    channelName: `contract-page:${contractId ?? "none"}`,
    subscriptions: [
      { table: "contracts", filter: contractId ? `id=eq.${contractId}` : undefined },
      { table: "milestone_schedules", filter: contractId ? `contract_id=eq.${contractId}` : undefined },
      { table: "disputes", filter: contractId ? `contract_id=eq.${contractId}` : undefined },
    ].filter((s) => !!contractId && !!s.filter) as Array<{ table: string; filter: string }>,
    onChange: () => {
      void loadAllRef.current();
    },
    enabled: !!contractId,
  });

  const loadAll = useCallback(async () => {
    const sb = getBrowserSupabase();
    if (!sb || !contractId) return;
    const { data: c } = await sb.from("contracts").select("*").eq("id", contractId).maybeSingle();
    if (!c) {
      setErr("合同不存在或无权查看。");
      setLoading(false);
      return;
    }
    const crow = c as ContractRow;
    setContract(crow);
    // 批15 服务地址受控读口：结案满 24h / 拉黑后服务端永久脱敏（前端不再直查协议行）
    try {
      const ar = await fetch(`/api/contracts/${contractId}/fulfill-address`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null) as { hidden?: boolean; onlineOnly?: boolean; exactAddress?: string | null; publicArea?: string | null } | null;
      if (ar) {
        setExactAddressShow(ar.hidden ? null : (ar.exactAddress ?? null));
        setPublicAreaShow(ar.publicArea ?? null);
        setAddressHidden(ar.hidden === true);
        setOnlineOnlyShow(ar.onlineOnly === true);
      }
    } catch {
      /* 地址读取失败不阻断合同页 */
    }

    // 批15 黑名单（我拉黑的人）：驱动门牌即时隐藏与聊天锁死
    void fetch("/api/blocks")
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { blocks?: Array<{ blockedId: string }> } | null) => {
        if (j?.blocks) setBlockedIds(j.blocks.map((b) => b.blockedId));
      })
      .catch(() => {});
    // 模块4 平台暂存凭证：已付款到平台暂存后拉支付状态读口取首笔成功流水
    if (crow.fund_status && crow.fund_status !== "PENDING_HELD" && crow.fund_status !== "PENDING") {
      try {
        const rr = await fetch(`/api/payment/status/${contractId}`);
        if (rr.ok) {
          const jj = (await rr.json().catch(() => null)) as { payments?: Array<{ channel: string | null; amount: number | null; status: string; provider_payment_id: string | null; created_at: string }> } | null;
          const okRow = (jj?.payments ?? []).find((p) => p.status === "SUCCEEDED");
          setEscrowReceipt(okRow ?? null);
        }
      } catch {
        /* 凭证读取失败不阻断合同页 */
      }
    }
    if (crow.demand_id) {
      const { data: d } = await sb
        .from("demands")
        .select("status, title, protocol_id, arrival_confirmed_at, arrival_code, arrival_distance_m")
        .eq("id", crow.demand_id)
        .maybeSingle();
      if (d) {
        const dd = d as { status: string; title: string; protocol_id?: string | null; arrival_confirmed_at?: string | null; arrival_code?: string | null; arrival_distance_m?: number | null };
        setDemandStatus(dd.status); setDemandTitle(dd.title); setDemandProtocolId(dd.protocol_id ?? null);
        setArrivalConfirmedAt(dd.arrival_confirmed_at ?? null); setArrivalCodeShow(dd.arrival_code ?? null); setArrivalDistanceM(dd.arrival_distance_m ?? null);
      }
    }
    // 模块7 评价统一读口：走服务端双盲接口（批15 起只回本人回执，对方内容永不下发本页）
    const revFetch = fetch(`/api/contracts/${contractId}/review`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null) as Promise<{ myState?: string; myRating?: number | null; peerSubmitted?: boolean; onWall?: boolean; peerReplyOnMine?: string | null; reviewUnlockAt?: string | null } | null>;
    const [{ data: ms }, revJson, { data: sp }] = await Promise.all([
      sb.from("milestone_schedules").select("id, title, amount, step_number, status, auto_confirm_at, submitted_at, revision_count, revision_comment").eq("contract_id", contractId).order("step_number", { ascending: true }),
      revFetch,
      sb.from("split_records").select("id, receiver_type, split_amount, status").eq("order_no", contractId),
    ]);
    if (revJson) {
      setMyReviewState((revJson.myState as "none" | "blind" | "done") ?? "none");
      setReviewInfo({
        myRating: revJson.myRating ?? null,
        peerSubmitted: revJson.peerSubmitted === true,
        onWall: revJson.onWall === true,
        peerReplyOnMine: revJson.peerReplyOnMine ?? null,
      });
      setReviewUnlockAt(revJson.reviewUnlockAt ?? null);
      setReviewCooldown(
        !!revJson.reviewUnlockAt && Number.isFinite(Date.parse(revJson.reviewUnlockAt)) && Date.parse(revJson.reviewUnlockAt) > Date.now(),
      );
    }
    if (ms) setMilestones(ms as MilestoneRow[]);
    if (sp) setSplits(sp as SplitRow[]);
    const pids = [crow.customer_id, crow.provider_id, crow.modified_by]
      .filter(Boolean) as string[];
    if (pids.length > 0) {
      // 模块1：对方名字改走公开信任名片 DTO（浏览器直查他人 profiles 受 RLS 锁死恒空）。
      const uniq = [...new Set(pids)];
      const entries = await Promise.all(
        uniq.map(async (pid) => {
          try {
            const r = await fetch(`/api/users/${pid}/trust-profile`);
            if (!r.ok) return null;
            const j = (await r.json().catch(() => null)) as { trustProfile?: { displayName?: string } } | null;
            return j?.trustProfile?.displayName ? ([pid, j.trustProfile.displayName] as const) : null;
          } catch {
            return null;
          }
        }),
      );
      const map: Record<string, string> = {};
      for (const e of entries) if (e) map[e[0]] = e[1];
      setNames(map);
    }
    setLoading(false);
    // setter 均为 useState 稳定引用，列全以满足 React Compiler 手工记忆校验（值不变）。
  }, [contractId, setContract, setDemandStatus, setDemandTitle, setDemandProtocolId, setErr, setLoading, setMilestones, setNames, setReviewInfo, setSplits, setExactAddressShow, setPublicAreaShow, setAddressHidden, setBlockedIds, setOnlineOnlyShow, setEscrowReceipt, setArrivalConfirmedAt, setArrivalCodeShow, setArrivalDistanceM, setMyReviewState, setReviewUnlockAt, setReviewCooldown]);

  // 模块5 原图画廊：已交验期拉存证真图与说明（买家核对凭证第一现场）
  useEffect(() => {
    const submitted = milestones.filter((m) => m.status === "SUBMITTED" || m.status === "RELEASED");
    if (submitted.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const m of submitted) {
        if (m.id.startsWith("__")) continue;
        try {
          const r = await fetch(`/api/contracts/${contractId}/inspect-proof?milestoneId=${encodeURIComponent(m.id)}`);
          if (!r.ok) continue;
          const j = (await r.json().catch(() => null)) as { images?: string[]; description?: string } | null;
          if (!cancelled && j?.images?.length) {
            setProofGallery((prev) => ({ ...prev, [m.id]: { images: j.images ?? [], description: j.description ?? "" } }));
          }
        } catch {
          /* 画廊读取失败不阻断验收主链 */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [milestones, contractId]);

  useEffect(() => {
    loadAllRef.current = loadAll;
    let cancelled = false;
    void (async () => {
      await loadAll();
      if (cancelled) return;
    })();
    return () => {
      cancelled = true;
    };
  }, [loadAll]);

  // 批20 D：免服务费券/豁免卡预读（独立 effect，不侵入 loadAll memoization；失败按无券静默）
  useEffect(() => {
    if (!contractId) return;
    let cancelled = false;
    queueMicrotask(() => {
      void fetch(`/api/contracts/${contractId}/fee-waiver-preview`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (!cancelled && j && typeof j.available === "boolean") setFeeWaiverPreview(j);
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
    };
  }, [contractId]);

  // 付款倒计时每秒跳动
  useEffect(() => {
    if (!contract || contract.fund_status !== "PENDING_HELD" || !contract.payment_deadline) return;
    const raf = requestAnimationFrame(() => setNowMs(Date.now()));
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(t);
    };
  }, [contract?.fund_status, contract?.payment_deadline, contract]);

  const isCustomer = !!user && contract?.customer_id === user.id;
  const isProvider = !!user && contract?.provider_id === user.id;
  const isParty = isCustomer || isProvider;
  const isDev = process.env.NODE_ENV !== "production";
  // 22A 环境感知支付通道：仅明确配置 mock、或非生产环境未配置时按本地测试通道口径；
  // 生产构建未配置正式通道时不再默认 mock 冒充测试通道，改为显式提示联系配置。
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

  const act = async (label: string, fn: () => Promise<{ ok: boolean; msg: string }>) => {
    setBusy(label);
    setErr("");
    try {
      const r = await fn();
      if (!r.ok) setErr(r.msg);
    } catch {
      setErr("请求失败，请稍后再试。");
    } finally {
      setBusy("");
      await loadAll();
    }
  };

  const postJson = async (path: string, body: unknown, method: string = "POST") => {
    const res = await fetch(path, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const j = (await res.json().catch(() => ({}))) as { error?: string; message?: string; reason?: string; detail?: string; code?: string; unlockAt?: string };
    return { ok: res.ok, status: res.status, json: j };
  };

  // 批12 行前改期：发起 / 响应（同意经 ConfirmDialog 二次确认在渲染处触发；面板 UI 已抽至 ContractReschedulePanel）
  const submitReschedule = async (atLocal: string, reasonText: string, useWaiverCard?: boolean): Promise<boolean> => {
    let succeeded = false;
    await act("reschedule", async () => {
      if (!atLocal) return { ok: false, msg: "请选择新的约定时间。" };
      if (!reasonText.trim()) return { ok: false, msg: "请填写改期原因，方便对方理解。" };
      const r = await postJson(`/api/contracts/${contractId}/reschedule`, {
        newStartsAt: new Date(atLocal).toISOString(),
        reason: reasonText.trim(),
        ...(useWaiverCard !== undefined ? { useWaiverCard } : {}),
      });
      if (!r.ok) return { ok: false, msg: (r.json as { error?: string }).error || "改期申请失败，请稍后重试。" };
      succeeded = true;
      return { ok: true, msg: "" };
    });
    return succeeded;
  };
  const respondReschedule = (action: "agree" | "reject") =>
    act(`reschedule-${action}`, async () => {
      const r = await postJson(`/api/contracts/${contractId}/reschedule/respond`, { action });
      if (!r.ok) return { ok: false, msg: (r.json as { error?: string }).error || "响应失败，请稍后重试。" };
      return { ok: true, msg: "" };
    });
  // 批13：toggleContractFav 已随 ContractSettledActions 抽出（收藏状态自持）

  const openNegotiate = () => {
    setNegAmount(String(terms.amountYuan ?? contract?.amount ?? ""));
    setNegStartsAt("");
    setNegNotes("");
    setNegReason("");
    setNegStages(
      (terms.stages ?? []).map((s) => ({ title: s.title, weightPct: s.weightPct, acceptance: s.acceptance })),
    );
    setShowNegotiate(true);
  };

  const submitNegotiate = () => {
    // 8A 就地校验：按钮旁红字，不再搬去页首红框。
    const sum = negStages.reduce((s, x) => s + (Number(x.weightPct) || 0), 0);
    if (negStages.length > 0 && sum !== 100) {
      setNegErr(`分期权重合计是 ${sum}，须等于 100，请调整后再提交。`);
      return Promise.resolve();
    }
    // 12 批三级合规：协商文本仅 违法红线前端先拦（偏好放行）；服务端落库再验一层。
    if (checkTextsCompliance([negNotes, negReason, ...negStages.flatMap((s) => [s.title, s.acceptance])]).tier === "hard") {
      setNegErr(COMPLIANCE_MESSAGE);
      return Promise.resolve();
    }
    setNegErr("");
    return act("negotiate", async () => {
      const body: Record<string, unknown> = { reason: negReason || undefined };
      if (negAmount) body.amount = Number(negAmount);
      if (negStartsAt) body.startsAt = new Date(negStartsAt).toISOString();
      if (negNotes) body.customNotes = negNotes;
      if (negStages.length > 0) body.stages = negStages;
      const r = await postJson(`/api/contracts/${contractId}/negotiate`, body);
      if (!r.ok) {
        setNegErr(`提交失败：${r.json.reason || r.json.message || r.json.error || `状态码 ${r.status}`}`);
        return { ok: true, msg: "" };
      }
      setShowNegotiate(false);
      // 模块3：提交成功立即重拉（不只等 Realtime），确保红绿对比与折叠全文即刻同步新条款
      await loadAll();
      return { ok: true, msg: "" };
    });
  };

  // 5A 一句话润色：把口语/语音转文字的大白话补充约定润色为规范条款（失败不阻断手填提交）。
  // 6 批结构化回填：AI 解析出新金额/时间/分期/条款/理由后自动填表（人核对后才点提交；失败走原文）。
  const polishNotes = async () => {
    const draft = negNotes.trim() || negReason.trim();
    setPolishMsg("");
    if (!draft) {
      setPolishMsg("先写一句大白话想法（或用语音转文字填入），再点 AI 润色。");
      return;
    }
    setPolishBusy(true);
    try {
      const r = await postJson("/api/haggle/polish", {
        draft,
        structuredDraft: true,
        priceYuan: terms.amountYuan ?? contract?.amount ?? undefined,
      });
      const j = r.json as {
        polished?: string;
        structured?: {
          amountYuan?: number;
          startsAtISO?: string;
          timeText?: string;
          stages?: Array<{ title: string; weightPct: number; acceptance: string }>;
          notes?: string;
          reason?: string;
        } | null;
      };
      const polished = j.polished?.trim();
      const st = j.structured ?? null;
      if (r.ok && (polished || st)) {
        const filled: string[] = [];
        if (st?.notes?.trim()) {
          setNegNotes(st.notes.trim());
          filled.push("条款");
        } else if (polished) {
          setNegNotes(polished);
          filled.push("条款");
        }
        if (st?.amountYuan) {
          setNegAmount(String(st.amountYuan));
          filled.push("金额");
        }
        if (st?.stages && st.stages.length > 0) {
          setNegStages(st.stages.map((s) => ({ title: s.title, weightPct: s.weightPct, acceptance: s.acceptance })));
          filled.push("分期");
        }
        if (st?.reason?.trim()) {
          setNegReason(st.reason.trim());
          filled.push("理由");
        }
        if (st?.startsAtISO) {
          const d = new Date(st.startsAtISO);
          if (!Number.isNaN(d.getTime())) {
            const p2 = (n: number) => String(n).padStart(2, "0");
            setNegStartsAt(
              `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`,
            );
            filled.push("时间");
          }
        } else if (st?.timeText?.trim()) {
          filled.push(`时间说法「${st.timeText.trim()}」请在时间框手动确认`);
        }
        setPolishMsg(
          filled.length > 0
            ? `AI 已自动填好${filled.join("、")}，请核对后提交修改（不对可直接改）。`
            : "AI 已润色为规范条款，可继续编辑后提交修改。",
        );
      } else {
        setPolishMsg("AI 润色暂时不可用，可直接用原文提交修改。");
      }
    } catch {
      setPolishMsg("AI 润色请求失败，可直接用原文提交修改。");
    } finally {
      setPolishBusy(false);
    }
  };

  const [negErr, setNegErr] = useState("");

  const doConfirm = (action: "confirm" | "reject" | "keep") =>
    act(action, async () => {
      const r = await postJson(`/api/contracts/${contractId}/confirm`, { action });
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `操作失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  const doPay = () =>
    act("pay", async () => {
      // 8B 实测揪出：不显式传通道时服务端默认走 PAYMENT_CHANNEL 环境（本地为 wechat），
      // 返回 200 预支付参数却不推进平台暂存——按钮显示「模拟付款到平台暂存」但点了没反应。显式对齐 UI 通道。
      const ch =
        process.env.NEXT_PUBLIC_PAYMENT_CHANNEL ||
        (process.env.NODE_ENV !== "production" ? "mock" : "");
      const r = await postJson("/api/payment/create", {
        contractId,
        channel: ch,
        // 批20 D：未勾选免服务费券时落 opt-out 意向（结算跳过券消费）；勾选零回归旧体
        ...(feeWaiverOn ? {} : { feeWaiverOptOut: true }),
      });
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `付款失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  const doDevExpire = () =>
    act("dev-expire", async () => {
      const r = await postJson(`/api/contracts/${contractId}/dev-expire`, {});
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `测试过期失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  const advance = (nextStatus: string) =>
    act(`advance-${nextStatus}`, async () => {
      if (!contract?.demand_id) return { ok: false, msg: "合同未关联需求。" };
      const body: Record<string, unknown> = { nextStatus };
      // 模块5 到场核验：ARRIVED 附当前定位；STARTED 附到场确认码（无则靠客户确认/近距定位门禁）
      if (nextStatus === "ARRIVED") {
        const p = await new WebGeoSrc().current().catch(() => null);
        if (p) { body.latitude = p.lat; body.longitude = p.lng; }
      }
      if (nextStatus === "ARRIVED" && isEldercare) { body.eldercareHealthConfirmed = elderHealth.confirmed; if (elderHealth.photoUrl) body.eldercareArrivalPhotoUrl = elderHealth.photoUrl; }
      if (nextStatus === "STARTED" && arrivalCodeInput.trim()) body.arrivalCode = arrivalCodeInput.trim();
      const r = await postJson(`/api/demands/${contract.demand_id}/status`, body, "PATCH");
      if (r.ok && nextStatus === "ARRIVED") await loadAll();
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `推进失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  // 8A 单轨交验：凭证规则全站唯一——照片每张算 1 条、文字说明算 1 条，至少 2 条；
  // 最后一期交验同时完成「申报完工」；无分期行整单合同走合成整单行（C2 消灭死路）。
  const submitMilestone = (row: MilestoneRow) => {
    const note = (submitNotes[row.id] ?? "").trim();
    const imgs = proofImages[row.id] ?? [];
    const proofCount = imgs.length + (note ? 1 : 0);
    if (proofCount < 2) {
      setFulfillErrs((prev) => ({
        ...prev,
        [row.id]: `还差凭证：至少需要 2 条（照片每张算 1 条、文字说明算 1 条），现在只有 ${proofCount} 条，请再补一张照片或写一句交付说明。`,
      }));
      return Promise.resolve();
    }
    setFulfillErrs((prev) => {
      const next = { ...prev };
      delete next[row.id];
      return next;
    });
    return act(`submit-${row.id}`, async () => {
      const isSynthetic = row.id === "__single__";
      const maxStep = milestones.reduce((mx, x) => Math.max(mx, x.step_number), 1);
      const isLast = isSynthetic || row.step_number === maxStep;
      if (isLast && nextStatus === "COMPLETED" && contract?.demand_id) {
        const urls = [...imgs, ...(note ? [note] : [])];
        const advRes = await postJson(
          `/api/demands/${contract.demand_id}/status`,
          { nextStatus: "COMPLETED", imageUrls: urls },
          "PATCH",
        );
        if (!advRes.ok) {
          setFulfillErrs((prev) => ({
            ...prev,
            [row.id]: `申报完工失败：${advRes.json.message || advRes.json.error || `状态码 ${advRes.status}`}`,
          }));
          return { ok: true, msg: "" };
        }
      }
      // 交付说明 + 真图先存证（服务端逐图真 SHA-256 并有界存图），失败不阻断交验
      await fetch("/api/provider/upload-proof", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contractId,
          imageData: note || `第${row.step_number}期完工照片×${imgs.length}`,
          description: `第${row.step_number}期交付：${row.title}${cleanupConfirmed[row.id] ? "（现场收尾整洁已恢复原貌）" : ""}`,
          milestoneId: isSynthetic ? undefined : row.id,
          images: imgs,
        }),
      }).catch(() => {});
      if (isSynthetic) return { ok: true, msg: "" };
      const r = await postJson(`/api/milestones/${row.id}/submit`, {});
      if (!r.ok) {
        setFulfillErrs((prev) => ({
          ...prev,
          [row.id]: `交验失败：${r.json.message || r.json.error || `状态码 ${r.status}`}`,
        }));
        return { ok: true, msg: "" };
      }
      return { ok: true, msg: "" };
    });
  };

  // 7B 交验选图：压缩后按期分存（≤3 张），缩略图可逐张移除。
  const pickProofImages = async (rowId: string, files: FileList | null) => {
    if (!files || files.length === 0) return;
    const picked: string[] = [];
    for (const f of Array.from(files).slice(0, 3)) {
      if (!f.type.startsWith("image/")) continue;
      const url = await downscalePhotoToDataUrl(f);
      if (url) picked.push(url);
    }
    if (picked.length > 0) {
      setProofImages((prev) => ({ ...prev, [rowId]: [...(prev[rowId] ?? []), ...picked].slice(0, 3) }));
    }
  };

  // 模块5 退回整改提交（下单人对已交验期填写意见 → 回待重交并清倒计时）
  const submitRevision = async () => {
    if (!revisionTarget) return;
    if (!revisionText.trim()) {
      setErr("请填写具体修改意见");
      return;
    }
    setRevisionBusy(true);
    try {
      const r = await postJson(`/api/contracts/${contractId}/milestones/${revisionTarget.id}/revision`, { comment: revisionText.trim() });
      if (!r.ok) {
        setErr(`退回失败：${r.json.message || r.json.error || `状态码 ${r.status}`}`);
        return;
      }
      setRevisionTarget(null);
      setRevisionText("");
      await loadAll();
    } catch {
      setErr("退回失败：网络异常，请稍后再试");
    } finally {
      setRevisionBusy(false);
    }
  };

  const releaseMilestone = (row: MilestoneRow) =>
    act(`release-${row.id}`, async () => {
      if (row.id === "__single__") {
        const r = await postJson(`/api/contracts/${contractId}/release-single`, {});
        return r.ok
          ? { ok: true, msg: "" }
          : { ok: false, msg: `整单放款失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
      }
      const r = await postJson(`/api/milestones/${row.id}/release`, {});
      return r.ok ? { ok: true, msg: "" } : { ok: false, msg: `放款失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  // 6 批 AI 视觉初检：只读参考（绝不自动放款），失败温柔降级，不影响确认放款主链。
  const inspectMilestone = async (row: MilestoneRow) => {
    setInspectBusyId(row.id);
    try {
      // 模块10 交验前预检复用同一接口：带上待传照片与说明（未提交也可检；买家侧无本地图时回落存证）
      const r = await postJson(`/api/contracts/${contractId}/inspect-proof`, {
        milestoneId: row.id.startsWith("__") ? undefined : row.id,
        images: (proofImages[row.id] ?? []).slice(0, 3),
        description: submitNotes[row.id] ?? "",
      });
      if (r.ok) {
        setInspectResults((prev) => ({ ...prev, [row.id]: r.json as InspectHint }));
      } else {
        setInspectResults((prev) => ({
          ...prev,
          [row.id]: {
            degraded: true,
            verdictHint: "AI 初检请求失败",
            riskPoints: [String(r.json.message || r.json.error || "请稍后重试，或直接按验收标准核对凭证")],
          },
        }));
      }
    } catch {
      setInspectResults((prev) => ({
        ...prev,
        [row.id]: { degraded: true, verdictHint: "AI 初检请求失败", riskPoints: ["网络异常，请直接按验收标准核对凭证"] },
      }));
    } finally {
      setInspectBusyId("");
    }
  };

  const cancelDemand = () =>
    act("cancel-demand", async () => {
      if (!contract?.demand_id) return { ok: false, msg: "合同未关联需求。" };
      const r = await postJson(`/api/demands/${contract.demand_id}/cancel`, { useWaiverCard: cancelWaiverOn });
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `取消失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  const submitReview = () =>
    act("review", async () => {
      const r = await postJson(`/api/contracts/${contractId}/review`, {
        rating: myRating,
        ...(reviewDims.punctuality != null ? { ratingPunctuality: reviewDims.punctuality } : {}),
        ...(reviewDims.professionalism != null ? { ratingProfessionalism: reviewDims.professionalism } : {}),
        ...(reviewDims.cleanliness != null ? { ratingCleanliness: reviewDims.cleanliness } : {}),
        comment: myComment || undefined,
        // 批15 私密安全/体验反馈：仅平台风控可见，绝不对外展示
        privateFeedback: myPrivateNote.trim() || undefined,
      });
      if (r.ok) {
        setMyPrivateNote("");
        await loadAll();
      } else if (r.json?.code === "REVIEW_COOLDOWN" && typeof r.json?.unlockAt === "string") {
        // 批19A：冷静期被服务端挡下 → 立刻渲染挡箭牌卡片（解锁时刻 HH:mm）
        setReviewUnlockAt(r.json.unlockAt);
        setReviewCooldown(true);
      }
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `评价失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  // 批19B 现场勘验补充项目：服务方发起（费用明细 + ≥1 故障照，服务端再验）
  const submitAddendum = () =>
    act("addendum-create", async () => {
      const r = await postJson(`/api/contracts/${contractId}/addendums`, {
        extraLaborYuan: Number(addLabor || 0),
        extraMaterialYuan: Number(addMaterial || 0),
        reason: addReason.trim(),
        damagePhotos: addDamagePhotos,
        receiptPhotos: addReceiptPhotos,
      });
      if (r.ok) {
        setAddLabor("");
        setAddMaterial("");
        setAddReason("");
        setAddDamagePhotos([]);
        setAddReceiptPhotos([]);
        await loadAll();
      }
      return r.ok
        ? { ok: true, msg: "补充项目申请已提交，等待买家确认。" }
        : { ok: false, msg: `补充项目发起失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  const respondAddendumAction = (addendumId: string, action: "accept" | "decline_inspection" | "reject") =>
    act(`addendum-respond-${addendumId}`, async () => {
      const r = await postJson(`/api/contracts/${contractId}/addendums/${addendumId}/respond`, { action });
      if (r.ok) await loadAll();
      return r.ok
        ? { ok: true, msg: action === "accept" ? "已同意补充项目并补足平台暂存。" : action === "decline_inspection" ? "已仅结清检测费，余款原路退回。" : "已拒绝本次补充项目。" }
        : { ok: false, msg: `处置失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });

  // 批15：被评方回复已移至匿名口碑墙（名片弹窗内完成，合同页不再承载回复框）

  // 4A 二次确认发起器：不可逆动作先弹站内确认（含金额与后果复述），确认后才真正执行。
  const askPay = () => {
    // 模块4 收银台透明：费用明细（合同价即实付、无附加费）+ 三大平台保障承诺 + 截止时间 + 可用通道
    void fetch("/api/payment/channels")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.channels) setPayChannels(j.channels);
      })
      .catch(() => {});
    setConfirmState({
      title: "付款到平台安全暂存",
      body: (
        <div className="space-y-1.5 text-sm leading-6">
          <p>
            合同《{terms.title || demandTitle || "服务订单"}》全款{" "}
            <span className="font-bold text-[var(--color-duo-eel)]">¥{amountLabel}</span>
          </p>
          <p className="rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-[var(--color-duo-blue-ink)]">
            费用明细：合同全款 ¥{amountLabel} · 无平台附加费（所见即所得，平台抽佣只在验收结算分配环节处理）
          </p>
          {feeWaiverPreview?.available && (
            <label className="flex min-h-[44px] items-center gap-2 rounded-2xl bg-amber-50 px-3 py-2 text-amber-900" data-testid="cashier-fee-waiver-row">
              <input
                type="checkbox"
                data-testid="cashier-fee-waiver-checkbox"
                className="size-5 shrink-0 accent-amber-500"
                checked={feeWaiverOn}
                onChange={(e) => setFeeWaiverOn(e.target.checked)}
              />
              <span>
                使用比例免服务费券（免 {feeWaiverPreview.discountPct ?? 0}% 平台服务费
                {feeWaiverPreview.estimatedDiscountYuan != null ? `，预计减免 ¥${feeWaiverPreview.estimatedDiscountYuan}` : ""}）
                <span className="block text-xs">平台补贴，不扣服务方工钱；勾选后结算时自动抵扣。</span>
              </span>
            </label>
          )}
          {feeWaiverPreview?.isDirectContract && (
            <p className="rounded-2xl bg-[var(--color-duo-polar)] px-3 py-2 text-[var(--color-duo-wolf)]" data-testid="cashier-direct-note">
              本单为自带关系直签平台暂存（固定 4%）：不叠加任何平台补贴券，会员减免不适用。
            </p>
          )}
          <ul className="list-disc pl-5 text-[var(--color-duo-eel)]">
            <li>全款锁存平台保障账户，服务方单独不可支取</li>
            <li>验收确认后才逐期放款，未达标款项不会自动打给服务方</li>
            <li>未服务按合同退款规则原路退回（取消/争议退款均生成退款流水可查）</li>
          </ul>
          {contract?.payment_deadline && (
            <p>请在 <b>{new Date(contract.payment_deadline).toLocaleString("zh-CN", { hour12: false })}</b> 前完成付款，超时合同将自动作废并释放需求。</p>
          )}
          {payChannels.length > 0 && (
            <p className="text-xs text-[var(--color-duo-wolf)]">当前可用通道：{payChannels.map((c) => c.label).join(" / ")}</p>
          )}
          {isMockPay && <p className="text-amber-700">当前为本地测试通道（模拟付款到平台暂存），不会真实扣款。</p>}
          {payConfigMissing && <p className="text-amber-700">正式支付通道尚未配置，请联系平台完成配置后再付款。</p>}
        </div>
      ),
      confirmLabel: isMockPay ? "确认模拟付款到平台暂存付款" : "确认全款付款到平台安全暂存",
      action: () => void doPay(),
    });
  };
  const askRelease = (m: MilestoneRow) =>
    setConfirmState({
      title: `确认验收并放款第${m.step_number}期`,
      body: (
        <div className="space-y-1">
          <p>
            本期《{m.title}》放款 <span className="font-bold text-[var(--color-duo-eel)]">¥{m.amount}</span>
          </p>
          <p>放款后款项不可撤回，请确认本期服务已按约定交付验收。</p>
        </div>
      ),
      confirmLabel: "确认验收并放款",
      action: () => void releaseMilestone(m),
    });
  const askReject = () =>
    setConfirmState({
      title: "拒绝修改并退回大厅",
      danger: true,
      body: "拒绝后本合同将作废，需求重新回到大厅等待其他服务方接单。若只是金额不合意，也可以选择「保持原约」继续原条款。",
      confirmLabel: "确认拒绝并退回大厅",
      action: () => void doConfirm("reject"),
    });
  const askCancel = () =>
    setConfirmState({
      title: "按统一规则取消需求",
      danger: true,
      body: (
        <div className="space-y-2">
          <p>取消后将按平台统一规则计算费用归属并结束本次委托，操作确认后立即生效。</p>
          {feeWaiverPreview?.waiverCardAvailable && (
            <label className="flex min-h-[44px] items-center gap-2 rounded-2xl bg-amber-50 px-3 py-2 text-amber-900" data-testid="cancel-waiver-row">
              <input
                type="checkbox"
                data-testid="cancel-waiver-checkbox"
                className="size-5 shrink-0 accent-amber-500"
                checked={cancelWaiverOn}
                onChange={(e) => setCancelWaiverOn(e.target.checked)}
              />
              使用 1 张改期/违约豁免卡，免除本次取消违约金
            </label>
          )}
        </div>
      ),
      confirmLabel: "确认取消",
      action: () => void cancelDemand(),
    });
  // 模块3 服务方待付款撤单：作废未付合同 + 释放需求回大厅（信用记一次违约）
  const doWithdraw = async () => {
    if (!contract?.demand_id) return;
    try {
      const r = await fetch(`/api/demands/${contract.demand_id}/unassign`, { method: "POST" });
      const j = (await r.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!r.ok) {
        setErr(j.message || j.error || "撤回失败，请稍后再试");
        return;
      }
      window.location.assign("/");
    } catch {
      setErr("撤回失败：网络异常，请稍后再试");
    }
  };
  const askWithdraw = () =>
    setConfirmState({
      title: "撤回接单",
      danger: true,
      body: (
        <div className="space-y-1.5">
          <p>确认撤回本单接单？未付款合同将作废，需求释放回大厅由其他师傅接单。</p>
          <p>撤回会按平台规则记一次服务方违约（信用分与限单将受影响），操作确认后立即生效。</p>
        </div>
      ),
      confirmLabel: "确认撤回接单",
      action: () => void doWithdraw(),
    });
  // 模块5 客户确认到达（旧页双确认接回新合同页，幂等）
  const doConfirmArrival = () =>
    act("confirm-arrival", async () => {
      if (!contract?.demand_id) return { ok: false, msg: "合同未关联需求。" };
      const r = await postJson(`/api/demands/${contract.demand_id}/confirm-arrival`, {});
      if (r.ok) await loadAll();
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `确认失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });
  // 批15 拉黑对方：二次确认后即时互锁（门牌隐藏 + 聊天锁死 + 匹配屏蔽）
  const askBlockOther = () => {
    const otherId = isCustomer ? contract?.provider_id : contract?.customer_id;
    if (!otherId) return;
    setConfirmState({
      title: "拉黑对方？",
      danger: true,
      body: "拉黑后将立即互锁：精确门牌隐藏、聊天关闭、以后不再互相匹配/接单/报价。历史合同与证据仍保留备查。确认拉黑吗？",
      confirmLabel: "确认拉黑",
      action: () => {
        void (async () => {
          const r = await fetch("/api/blocks", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ blockedId: otherId }),
          }).catch(() => null);
          if (r?.ok) await loadAll();
        })();
      },
    });
  };

  // 4B 原生安全守护 SOS：真实 /api/sos/trigger（冻结订单 + 值班报警 + 证据锚点），确认后发送。
  // 批15：silent=true 为隐蔽静默 SOS（长按 3 秒触发，不弹确认窗，界面保持平静）
  const doSos = (silentMode = false) =>
    act("sos", async () => {
      if (!contract?.demand_id) return { ok: false, msg: "合同未关联需求。" };
      // 模块5 真实快照：当前定位 + 守护轨迹尾点 + 录音存证摘要（不再对 {0,0} 算空哈希）
      const geo = await new WebGeoSrc().current().catch(() => null);
      const trail = snapshotGeoTrail();
      const r = await postJson("/api/sos/trigger", {
        protocolId: demandProtocolId || undefined,
        waveId: contract.demand_id,
        note: "合同服务紧急求助（合同页安全守护区）",
        silent: silentMode,
        level: 3,
        latitude: geo?.lat,
        longitude: geo?.lng,
        snapshot: {
          snapshotId: `cw-${Date.now()}`,
          level: 3,
          timestamp: Date.now(),
          trajectoryPayload: { pointCount: trail.length, points: trail.slice(-10) },
          audioEvidenceSummary: { chunkCount: audioVaultCount() },
        },
      });
      if (r.ok) {
        setSosSent(true);
        const notice = (r.json as { contactNotice?: { cardText?: string } | null }).contactNotice;
        if (notice?.cardText) setSosCardText(notice.cardText);
      }
      return r.ok
        ? { ok: true, msg: "" }
        : { ok: false, msg: `SOS 发送失败：${r.json.message || r.json.error || `状态码 ${r.status}`}` };
    });
  const askSos = () =>
    setConfirmState({
      title: "紧急 SOS 求助",
      danger: true,
      body: "确认触发吗？平台值班将立即收到报警，相关订单会被冻结并留存证据。请在确保自身安全的前提下操作。",
      confirmLabel: "确认发送 SOS",
      action: () => void doSos(),
    });

  if (loading) return <ContractSkeleton />;
  if (!contract) {
    return (
      <div className="rounded-2xl bg-red-50 px-4 py-3 text-sm text-red-800">{err || "合同不存在。"}</div>
    );
  }

  const fund = contract.fund_status ?? "";
  // 批15 锁聊计算：结案满 48h（无未决争议）或与对方互拉黑 → 只读存档
  const otherPartyId = isCustomer ? contract.provider_id : contract.customer_id;
  const blockedEither = !!otherPartyId && blockedIds.includes(String(otherPartyId));
  const chatLocked = isChatLocked({
    fundStatus: fund,
    settledAt: contract.settled_at ?? contract.updated_at ?? null,
    disputeStatus: contract.dispute_status ?? null,
    blockedEither,
  });
  // 批15 RideCheck 前端探询：已开工超时未完工且守护条无新报平安时弹复位横幅（与 cron 同一判定式）
  const rideDurationMinutes = (() => {
    const t = terms as unknown as Record<string, unknown>;
    const biz = (t.bizParams ?? {}) as Record<string, unknown>;
    const d1 = Number(t.durationMinutes);
    const d2 = Number(biz.durationMinutes);
    return Number.isFinite(d1) && d1 > 0 ? d1 : Number.isFinite(d2) && d2 > 0 ? d2 : null;
  })();
  const rideOverdue =
    fund === "HELD" &&
    (contract.service_stage ?? 0) >= 2 &&
    isRideOverdue({ stageEnteredAt: contract.stage_entered_at ?? null, durationMinutes: rideDurationMinutes });
  // 批17B 质保窗：只读合同快照（terms.warrantyDays + 结算落戳 warranty_expires_at），禁读当前模板
  const warrantyDays = (() => {
    const n = Number((terms as unknown as Record<string, unknown>)?.warrantyDays);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  })();
  const warrantyExpiresAt: string | null = (() => {
    if (contract.warranty_expires_at) return contract.warranty_expires_at;
    const settledIso = contract.settled_at ?? null;
    if (!settledIso || warrantyDays <= 0) return null;
    const ms = Date.parse(settledIso);
    return Number.isFinite(ms) ? new Date(ms + warrantyDays * 86_400_000).toISOString() : null;
  })();
  // （批18 ETA 拉取 effect 在顶部 etaInfo 状态旁，就地派生 fund/isCustomer 后拉取）
  const neg = contract.negotiation_status ?? "NONE";
  const diffs = contract.terms_diff ?? [];
  // 批15：本人是否已评只由回执状态判定（对方评价内容永不下发本页）
  const myReview = myReviewState !== "none" ? { rating: reviewInfo.myRating ?? 0 } : undefined;
  // 批19A 冷静期派生（挡箭牌卡文案 HH:mm；激活态见 loadAll 写入的 reviewCooldown 状态）
  const reviewCooldownActive = reviewCooldown;
  const reviewUnlockClock = reviewUnlockAt
    ? new Date(reviewUnlockAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })
    : "";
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

  // 4B 全生命周期步骤条：接单定稿 → 全款平台暂存 → 服务交付 → 验收结算 → 互评（当前步 + 下一步指引）。
  const STEP_LABELS = ["接单定稿", "全款平台暂存", "服务交付", "验收结算", "互评"];
  // 8A 步骤由实际进度驱动（fund + 协商态 + 里程碑/需求状态），不再 HELD 一律第 3 步。
  const anyReleased = milestones.some((m) => m.status === "RELEASED");
  const allReleased = milestones.length > 0 && milestones.every((m) => m.status === "RELEASED");
  const stepCurrent =
    fund === "CANCELLED"
      ? -1
      : fund === "SETTLED"
        ? myReview
          ? 5
          : 4
        : fund === "COMPLETED" || fund === "SATISFACTION_HELD"
          ? 3
          : fund === "HELD"
            ? allReleased || anyReleased
              ? 3
              : 2
            : neg === "LOCKED"
              ? 1
              : 0;
  // 模块3 版本与来源标签 + 双方确认戳（DocuSign 式仪式感）
  const sourceMode = (terms as unknown as Record<string, unknown>)?.sourceMode as string | undefined;
  const versionLabel =
    fund === "CANCELLED"
      ? "已作废"
      : neg === "LOCKED"
        ? "已签署锁定"
        : neg === "PENDING_COUNTERPARTY_CONFIRM"
          ? sourceMode === "A2_QUOTE"
            ? "报价待确认版"
            : `v${(contract.negotiation_round ?? 1) + 1} 协商修订版`
          : "v1 初稿";
  const sourceLabel =
    sourceMode === "A2_QUOTE" ? "报价接单" : sourceMode === "B_SELECTED_QUOTE" ? "多人选标选定" : "快接直签";
  const fmtStamp = (iso?: string | null) =>
    iso ? new Date(iso).toLocaleString("zh-CN", { hour12: false }) : null;
  const nextHint =
    fund === "CANCELLED"
      ? "本协议已作废，需求已退回大厅。"
      : fund === "SETTLED"
        ? myReview
          ? "双方评价已完成，感谢使用。"
          : "下一步：给对方评个分，评价将展示在对方主页。"
        : fund === "COMPLETED" || fund === "SATISFACTION_HELD"
          ? "服务已完成，款项正在结算分账中。"
          : fund === "HELD"
            ? isProvider
              ? "下一步：按下方时间线推进（出发→到场→开工），每期备齐凭证后点「提交交付验收」。"
              : "下一步：服务方每交验一期，您就在该期卡片点「确认验收并放款」。"
            : neg === "PENDING_COUNTERPARTY_CONFIRM"
              ? contract.modified_by === user?.id
                ? "下一步：等待对方确认修改约定（对方会收到通知）。"
                : "下一步：查看上方红绿对比，接受修改、保持原约或拒绝退回大厅，三选一。"
              : neg === "LOCKED"
                ? isCustomer
                  ? "下一步：点击下方「全款付款到平台安全暂存」完成付款到平台暂存。"
                  : "下一步：等待下单人完成付款到平台暂存，付款后即可开始服务。"
                : isCustomer
                  ? "下一步：直接去付款到平台暂存，或先发起一次修改约定。"
                  : "接单要点已生成：请先核对下方约定；如需调整可发起一次修改约定，随后等待下单人确认并付款到平台暂存。";

  // 8A C2：无分期行的存量整单合同合成一行展示（交验→整单放款闭环，不再死路）。
  const displayMilestones: MilestoneRow[] =
    milestones.length > 0
      ? milestones
      : [
          {
            id: "__single__",
            title: terms.stages?.[0]?.title ?? "整单一次交付",
            amount: Number(terms.amountYuan ?? contract?.amount ?? 0),
            step_number: 1,
            status: demandStatus === "COMPLETED" ? "SUBMITTED" : "PENDING",
          },
        ];
  const fulfillRank =
    demandStatus === "COMPLETED" ? 4 : demandStatus === "STARTED" ? 3 : demandStatus === "ARRIVED" ? 2 : demandStatus === "DEPARTED" ? 1 : 0;

  // 22B 当前情境主卡：按 fund x 角色 x stepCurrent 呈现唯一最焦点下一步（纯展示计算，不改状态机）
  const primarySituation: { tab: "fulfill" | "protocol" | "chat" | "safety"; title: string; desc: string; cta: string } = (() => {
    if (fund === "PENDING_HELD" && neg === "PENDING_COUNTERPARTY_CONFIRM") {
      return contract.modified_by === user?.id
        ? { tab: "protocol" as const, title: "等待对方决定修改约定", desc: "修改已提交，对方处理前协议保持冻结。", cta: "查看修改进度" }
        : { tab: "protocol" as const, title: "有一项修改约定待您决定", desc: "先看红绿对比，再三选一处理；决定前请勿付款。", cta: "去处理决定" };
    }
    if (fund === "PENDING_HELD" && neg === "LOCKED" && isCustomer) {
      return { tab: "protocol" as const, title: "协议已锁定，去完成全款平台暂存", desc: "全款进入平台保障暂存后，服务方即可服务。", cta: "去完成付款到平台暂存" };
    }
    if (fund === "PENDING_HELD") {
      return isCustomer
        ? { tab: "protocol" as const, title: "先确认协议，再付款到平台暂存", desc: "核对契约四块与金额，确认无误后完成全款平台暂存。", cta: "去确认协议" }
        : { tab: "protocol" as const, title: "核对接单要点后确认", desc: "确认要点或发起一次修改约定，等下单人付款后服务。", cta: "去确认接单要点" };
    }
    if (fund === "HELD") {
      if (isProvider) return { tab: "fulfill" as const, title: demandStatus === "COMPLETED" ? "等待买家逐期验收放款" : "继续服务并完成交验", desc: nextHint, cta: "去服务与交验" };
      const hasSubmitted = displayMilestones.some((m) => m.status === "SUBMITTED");
      return { tab: "fulfill" as const, title: hasSubmitted ? "本期交付已提交，请验收放款" : "等待服务方服务，可查看进度", desc: nextHint, cta: hasSubmitted ? "去验收放款" : "查看服务进度" };
    }
    if (fund === "COMPLETED" || fund === "SATISFACTION_HELD") {
      return { tab: "safety" as const, title: "结算处理中", desc: "款项正在分账，明细生成后在此展示。", cta: "查看结算进度" };
    }
    if (fund === "SETTLED") {
      return { tab: "safety" as const, title: myReviewState === "none" ? "订单已结案，去写匿名评价" : "订单已结案，可查看质保与售后", desc: "评价匿名入池；质保窗内仍可申请返修。", cta: "去评价与售后" };
    }
    return { tab: "protocol" as const, title: "查看协议详情", desc: nextHint, cta: "查看协议" };
  })();

  // 22B 有效页签：用户 override 优先，否则按 fund 默认（派生无 effect，避开 Hooks 顺序与级联渲染）
  const activeTab: "fulfill" | "protocol" | "chat" | "safety" =
    tabOverride ??
    (fund === "HELD"
      ? "fulfill"
      : fund === "SETTLED" || fund === "COMPLETED" || fund === "SATISFACTION_HELD"
        ? "safety"
        : "protocol");
  const setActiveTab = (tab: "fulfill" | "protocol" | "chat" | "safety") => setTabOverride(tab);

  return (
    <div className="space-y-6">
      <nav aria-label="面包屑" className="flex min-h-[44px] items-center gap-1.5 text-sm text-[var(--color-duo-wolf)]">
        <Link href="/" className="text-[var(--color-duo-blue-ink)] hover:underline">工作台</Link>
        <span aria-hidden>/</span>
        <Link href="/workspace" className="text-[var(--color-duo-blue-ink)] hover:underline">我的合同</Link>
        <span aria-hidden>/</span>
        <span className="font-medium text-[var(--color-duo-eel)]">智能协议详情</span>
      </nav>

      {/* 22B 紧凑吸顶状态条：状态徽 + 金额 + 下一步指引 + 唯一主操作 + 聊天未读快速切 Tab */}
      <div className="sticky top-16 z-40 flex flex-wrap items-center gap-2 rounded-2xl border border-[var(--color-duo-swan)] bg-white/90 px-4 py-2.5 shadow-sm backdrop-blur-xl" data-testid="contract-sticky-bar">
        <span className="rounded-full bg-[var(--color-duo-blue-mist)] px-3 py-1 text-xs font-bold text-[var(--color-duo-blue-ink)]">{FUND_STATUS_LABELS[fund] ?? UNKNOWN_STATUS_LABEL}</span>
        <span className="text-sm font-black text-[var(--color-duo-eel)]">¥{terms.amountYuan ?? contract.amount ?? "—"}</span>
        <span className="min-w-0 flex-1 truncate text-sm text-[var(--color-duo-wolf)]">{nextHint}</span>
        <button
          type="button"
          data-testid="contract-primary-action"
          onClick={() => setActiveTab(primarySituation.tab)}
          className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm active:scale-[0.98]"
        >
          {primarySituation.cta}
        </button>
        <button
          type="button"
          data-testid="contract-sticky-chat"
          onClick={() => setActiveTab("chat")}
          aria-label="查看双方沟通"
          className="relative inline-flex min-h-[44px] items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)] shadow-sm"
        >
          <MessagesSquare className="size-4" aria-hidden="true" />沟通
          {chatUnread > 0 && (
            <span data-testid="contract-chat-unread-badge" className="absolute -right-1 -top-1 flex min-h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-black text-white">
              {chatUnread > 99 ? "99+" : chatUnread}
            </span>
          )}
        </button>
      </div>

      {/* 22B 当前情境主卡：唯一最焦点下一步（与吸顶条主钮同目标页签） */}
      <section className="rounded-2xl border border-[var(--color-duo-green)]/40 bg-[var(--color-duo-polar)] p-4" data-testid="contract-primary-card">
        <h2 className="flex items-center gap-1.5 text-base font-bold text-[var(--color-duo-green-ink)]"><ShieldCheck className="size-5" aria-hidden="true" />{primarySituation.title}</h2>
        <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">{primarySituation.desc}</p>
        <button
          type="button"
          data-testid="contract-primary-card-btn"
          onClick={() => setActiveTab(primarySituation.tab)}
          className="mt-3 inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-blue)] px-4 text-sm font-bold text-white shadow-sm active:scale-[0.98]"
        >
          {primarySituation.cta}
        </button>
      </section>

      {/* 22B 四 Tab 分流主内容 */}
      <div className="flex flex-wrap gap-1.5 rounded-2xl border border-[var(--color-duo-swan)] bg-white p-1.5 shadow-sm" role="tablist" aria-label="合同内容分区">
        {([["fulfill", "服务与验收"], ["protocol", "协议与补充项目质保"], ["chat", "双方沟通"], ["safety", "安全与售后"]] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={activeTab === key}
            data-testid={`contract-tab-${key}`}
            onClick={() => setActiveTab(key)}
            className={`inline-flex min-h-[44px] items-center rounded-full px-4 text-sm transition-colors ${
              activeTab === key
                ? "bg-[var(--color-duo-eel)] font-bold text-white shadow-sm"
                : "text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)]"
            }`}
          >
            {label}
            {key === "chat" && chatUnread > 0 && (
              <span data-testid="contract-tab-unread-badge" className="ml-1.5 flex min-h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-black text-white">
                {chatUnread > 99 ? "99+" : chatUnread}
              </span>
            )}
          </button>
        ))}
      </div>

      <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
        {/* 8A 进度条：按实际状态驱动的纯展示（不可点，非导航控件） */}
        <p className="text-[11px] font-medium text-[var(--color-duo-hare)]">流程进度</p>
        <ol className="flex gap-1 overflow-x-auto pb-2" aria-label="合同进度">
          {STEP_LABELS.map((label, i) => {
            const done = stepCurrent === 5 || i < stepCurrent;
            const current = i === stepCurrent;
            return (
              <li key={label} aria-current={current ? "step" : undefined} className="flex shrink-0 items-center gap-1">
                <span
                  className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                    done
                      ? "bg-[var(--color-duo-green)] text-neutral-900"
                      : current
                        ? "bg-[var(--color-duo-blue)] text-white"
                        : "bg-[var(--color-duo-polar)] text-[var(--color-duo-hare)]"
                  }`}
                >
                  {done ? "✓" : i + 1}
                </span>
                <span className={`whitespace-nowrap text-sm ${current ? "font-bold text-[var(--color-duo-eel)]" : done ? "text-[var(--color-duo-blue-ink)]" : "text-[var(--color-duo-hare)]"}`}>
                  {label}
                </span>
                {i < STEP_LABELS.length - 1 && <span aria-hidden className="px-0.5 text-[var(--color-duo-hare)]">→</span>}
              </li>
            );
          })}
        </ol>
        <p className="pb-3 text-sm text-[var(--color-duo-blue-ink)]">{nextHint}</p>
        <div className="flex flex-wrap items-start gap-3 border-t border-[var(--color-duo-swan)] pt-4">
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-bold text-[var(--color-duo-eel)]">{terms.title || demandTitle || "服务订单"}</h1>
            <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
              合同金额 <span className="font-bold text-[var(--color-duo-eel)]">¥{terms.amountYuan ?? contract.amount ?? "—"}</span>
              {" · "}
              {FUND_STATUS_LABELS[fund] ?? UNKNOWN_STATUS_LABEL}
              {" · "}
              {NEGOTIATION_LABELS[neg] ?? UNKNOWN_STATUS_LABEL}
              {demandStatus && <> · 需求状态：{DEMAND_STATUS_LABELS[demandStatus] ?? UNKNOWN_STATUS_LABEL}</>}
            </p>
            <p className="mt-1 text-[11px] leading-4 text-[var(--color-duo-hare)]" data-testid="contract-stamps">
              电子协议存证编号 OTC-{String(contract.id).slice(0, 8).toUpperCase()}
              {contract.created_at ? ` · 建约 ${fmtStamp(contract.created_at as string)}` : ""}
              {` · 下单人确认 ${fmtStamp(contract.agreed_by_customer_at as string | null) ?? "待确认"}`}
              {` · 服务方确认 ${fmtStamp(contract.agreed_by_provider_at as string | null) ?? "待确认"}`}
            </p>
            <p className="mt-1 text-xs text-[var(--color-duo-wolf)]">
              下单人：
              <button
                type="button"
                data-testid="trust-entry-customer"
                onClick={() => contract.customer_id && setTrustUserId(contract.customer_id)}
                className="font-bold text-[var(--color-duo-blue-ink)] underline"
              >
                {names[contract.customer_id ?? ""] ?? "—"}
              </button>
              {" · 服务方："}
              <button
                type="button"
                data-testid="trust-entry-provider"
                onClick={() => contract.provider_id && setTrustUserId(contract.provider_id)}
                className="font-bold text-[var(--color-duo-blue-ink)] underline"
              >
                {names[contract.provider_id ?? ""] ?? "—"}
              </button>
            </p>
            {onlineOnlyShow ? (
              <p className="mt-1 flex items-center gap-1 text-xs font-bold text-[var(--color-duo-blue-ink)]" data-testid="contract-online-only"><Monitor className="size-4" aria-hidden="true" />纯线上远程交付（无地址服务）</p>
            ) : exactAddressShow ? (
              <p className="mt-1 text-xs text-[var(--color-duo-wolf)]" data-testid="contract-exact-address">
                服务地址（仅双方可见）：{exactAddressShow}
              </p>
            ) : addressHidden ? (
              <p className="mt-1 text-xs text-[var(--color-duo-wolf)]" data-testid="contract-address-hidden">
                服务商圈：{publicAreaShow ?? "已隐藏"}（出于隐私安全保护，精确门牌已自动隐藏）
              </p>
            ) : null}
            {isProvider && (
              <p className="mt-1 text-xs font-medium text-[var(--color-duo-blue-ink)]">
                接单确认与服务约定（源自下单人要约 · AI 辅助整理条款）
                {fund === "PENDING_HELD" &&
                  ` · 已接单，等待下单人付款到平台暂存${contract.amount ? `（完成后预计结算 ${formatYuan((Number(contract.amount) - (terms.commission?.commissionYuan ?? Number(contract.amount) * (terms.commission?.effectiveRate ?? terms.commission?.platform ?? 0))))}${terms.commission?.capped ? "，抽佣已按单笔封顶 ¥300" : ""}）` : ""}`}
              </p>
            )}
          </div>
          <span className="flex flex-wrap items-center gap-1.5">
            <span
              className={`rounded-full px-3 py-1 text-xs font-bold ${
                neg === "LOCKED"
                  ? "bg-[var(--color-duo-green)] text-neutral-900"
                  : "bg-[var(--color-duo-blue-mist)] text-[var(--color-duo-blue-ink)]"
              }`}
              data-testid="contract-version-label"
            >
              {versionLabel}
            </span>
            <span className="rounded-full bg-[var(--color-duo-polar)] px-3 py-1 text-xs font-medium text-[var(--color-duo-wolf)]">
              {sourceLabel}
            </span>
            <span className="rounded-full bg-[var(--color-duo-blue-mist)] px-3 py-1 text-xs font-medium text-[var(--color-duo-blue-ink)]">
              {terms.generatedBy === "llm" ? (
                <span className="inline-flex items-center gap-1"><Bot className="size-3.5" aria-hidden="true" />AI 生成协议草案</span>
              ) : (
                <span className="inline-flex items-center gap-1"><FileText className="size-3.5" aria-hidden="true" />平台标准协议</span>
              )}
            </span>
          </span>
        </div>

        {fund === "PENDING_HELD" && deadlineMs && (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-2xl bg-amber-50 px-4 py-3">
            <span className="text-sm text-amber-900">付款倒计时</span>
            <span className={`font-mono text-xl font-bold ${nowMs > 0 && deadlineMs - nowMs <= 0 ? "text-red-700" : "text-amber-900"}`}>
              {nowMs > 0 ? formatCountdown(deadlineMs - nowMs) : "计算中…"}
            </span>
            <span className="text-xs text-amber-800">超时未付款将自动作废合同，并把需求释放回大厅。</span>
          </div>
        )}
        {isDev && isParty && fund === "PENDING_HELD" && (
          <p className="mt-1 text-right">
            <button
              onClick={() => void doDevExpire()}
              disabled={busy === "dev-expire"}
              className="text-[11px] text-amber-600 underline hover:text-amber-800 disabled:opacity-50"
            >
              开发工具：立即过期（仅本地）
            </button>
          </p>
        )}

        {err && <p className="mt-3 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800">{err}</p>}
        {!isParty && user && (<p className="mt-3 rounded-lg bg-[var(--color-duo-polar)] px-4 py-3 text-sm text-[var(--color-duo-wolf)]">您是旁观者，仅可查看协议内容，操作按钮不对您开放。</p>)}<FamilyProxyPayBanner contractId={contractId} amountLabel={amountLabel} isMockPay={isMockPay} payConfigMissing={payConfigMissing} onPaid={() => void loadAll()} />
      </section>

      {activeTab === "protocol" && (
      <div className="space-y-6" data-testid="contract-tab-panel-protocol">
      {diffs.length > 0 && (
        <section className="rounded-2xl border-2 border-red-300 bg-red-50 p-5">
          <h2 className="flex items-center gap-1.5 font-bold text-red-900"><TriangleAlert className="size-5" aria-hidden="true" />修改约定变更对比（限 1 次机会）</h2>
          <p className="mt-1 text-sm text-red-800">
            发起方：{contract.modified_by ? (names[contract.modified_by] ?? "对方") : "—"}
            {contract.modify_reason ? ` · 理由：${contract.modify_reason}` : ""}
          </p>
          <ul className="mt-3 space-y-2">
            {diffs.map((d, i) =>
              d.field === "stages" ? (
                <li key={i} className="rounded-lg bg-white px-3 py-2 text-base" data-testid="diff-stages">
                  <span className="font-medium text-[var(--color-duo-eel)]">{d.label}：</span>
                  <span className="mt-1 block space-y-1">
                    {diffStageRows(d.before, d.after).map((r) => {
                      const fmt = (s?: { title: string; weightPct?: number; amountYuan?: number }) =>
                        s ? `${s.title || "未命名"}${s.weightPct != null ? ` · ${s.weightPct}%` : ""}${s.amountYuan != null ? ` · ¥${s.amountYuan}` : ""}` : "";
                      return (
                        <span key={r.index} className="flex flex-wrap items-center gap-1.5 text-sm">
                          <span className="font-bold text-[var(--color-duo-wolf)]">第{r.index + 1}期：</span>
                          {r.status === "added" && <span className="rounded bg-[var(--color-duo-blue-mist)] px-2 py-0.5 font-bold text-[var(--color-duo-green-ink)]">新增「{fmt(r.after)}」</span>}
                          {r.status === "removed" && <span className="rounded bg-red-100 px-2 py-0.5 text-red-800 line-through">删除「{fmt(r.before)}」</span>}
                          {r.status === "changed" && (
                            <>
                              <span className="rounded bg-red-100 px-2 py-0.5 text-red-800 line-through">{fmt(r.before)}</span>
                              <span aria-hidden>→</span>
                              <span className="rounded bg-[var(--color-duo-blue-mist)] px-2 py-0.5 font-bold text-[var(--color-duo-green-ink)]">{fmt(r.after)}</span>
                            </>
                          )}
                          {r.status === "same" && <span className="text-[var(--color-duo-hare)]">「{fmt(r.after)}」未变</span>}
                        </span>
                      );
                    })}
                  </span>
                  <span className="ml-1 rounded-full bg-[var(--color-duo-eel)] px-2 py-0.5 align-middle text-[11px] font-bold text-white">[已修改]</span>
                </li>
              ) : (
                <li key={i} className="flex flex-wrap items-center gap-2 rounded-lg bg-white px-3 py-2 text-base">
                  <span className="font-medium text-[var(--color-duo-eel)]">{d.label}：</span>
                  <span className="rounded bg-red-100 px-2 py-0.5 text-red-800 line-through">{formatDiffValue(d.before)}</span>
                  <span aria-hidden>→</span>
                  <span className="rounded bg-[var(--color-duo-blue-mist)] px-2 py-0.5 font-bold text-[var(--color-duo-green-ink)]">{formatDiffValue(d.after)}</span>
                  <span className="rounded-full bg-[var(--color-duo-eel)] px-2 py-0.5 text-[11px] font-bold text-white">[已修改]</span>
                </li>
              ),
            )}
          </ul>
        </section>
      )}

      {/* 6 批 80/20：人话契约执行卡片为主视觉（占 80%），完整法律全文折叠收纳于底部 */}
      <section className="grid gap-4 lg:grid-cols-2">
        <div className="duo-card p-5">
          <h2 className="font-bold text-[var(--color-duo-eel)]">① 交付清单与核心要求</h2>
          <p className="mt-1 text-sm font-medium text-[var(--color-duo-wolf)]">
            {terms.title || demandTitle || "本订单服务"}
          </p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm leading-6 text-[var(--color-duo-wolf)]">
            {(terms.stages ?? []).map((s, i) => (
              <li key={i}>
                <span className="font-medium text-[var(--color-duo-eel)]">{s.title}</span>：{s.acceptance}
              </li>
            ))}
            {(terms.stages ?? []).length === 0 && <li>按订单整体交付并验收</li>}
          </ol>
          <p className="mt-2 text-sm text-[var(--color-duo-wolf)]">
            <span className="font-medium text-[var(--color-duo-eel)]">服务证据：</span>
            {(terms.evidence ?? []).map((e) => `${e.label}${e.required ? "（必填）" : ""}`).join("、") || "完工照片"}
          </p>
          {terms.customNotes && (
            <p className="mt-2 rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-sm leading-6 text-[var(--color-duo-blue-ink)]">
              特别约定：{terms.customNotes}
            </p>
          )}
        </div>

        <div className="duo-card p-5">
          <h2 className="font-bold text-[var(--color-duo-eel)]">② 时间与地点约定</h2>
          <div className="mt-2 space-y-1 text-sm leading-6 text-[var(--color-duo-wolf)]">
            <p>
              <span className="font-medium text-[var(--color-duo-eel)]">约定开始：</span>
              {terms.startsAt ? new Date(terms.startsAt).toLocaleString() : "待双方约定（以订单时间口径为准）"}
            </p>
            <p>
              <span className="font-medium text-[var(--color-duo-eel)]">服务地点：</span>
              {terms.area || "按订单约定地点服务（见需求详情）"}
            </p>
            <p>
              <span className="font-medium text-[var(--color-duo-eel)]">服务进度：</span>
              {DEMAND_STATUS_LABELS[demandStatus ?? ""] ?? UNKNOWN_STATUS_LABEL}
            </p>
          </div>
          <h3 className="mt-4 text-sm font-bold text-[var(--color-duo-eel)]">③ 总金额与分期里程碑</h3>
          <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
            总金额 <span className="text-base font-bold text-[var(--color-duo-eel)]">¥{amountLabel}</span>
            {" · 平台保障状态："}
            {FUND_STATUS_LABELS[fund ?? ""] ?? UNKNOWN_STATUS_LABEL}
            {" · 全款由平台保障，验收后逐期放款"}
          </p>
          <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm leading-6 text-[var(--color-duo-wolf)]">
            {(terms.stages ?? []).map((s, i) => (
              <li key={i}>
                {s.title}（{s.weightPct}%）：¥{s.amountYuan ?? "—"}
                <span className="text-[var(--color-duo-hare)]"> · 凭证：{s.acceptance}</span>
              </li>
            ))}
            {(terms.stages ?? []).length === 0 && <li>整单验收后一次性放款</li>}
          </ol>
        </div>

        <div className="duo-card p-5 lg:col-span-2">
          <h2 className="font-bold text-[var(--color-duo-eel)]">④ 行业保障与违约赔付摘要</h2>
          {refundGroups.customerFault.length > 0 && (
            <div className="mt-2">
              <h3 className="text-sm font-semibold text-[var(--color-duo-eel)]">若下单人取消/违约</h3>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-6 text-[var(--color-duo-wolf)]">
                {refundGroups.customerFault.map((it, i) => (
                  <li key={i}>
                    {it.stageLabel}
                    {it.withinHours ? `（开始前 ${it.withinHours} 小时内）` : ""}：{it.outcomeText}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {refundGroups.providerFault.length > 0 && (
            <div className="mt-2">
              <h3 className="text-sm font-semibold text-[var(--color-duo-eel)]">若服务方爽约/违约</h3>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-sm leading-6 text-[var(--color-duo-wolf)]">
                {refundGroups.providerFault.map((it, i) => (
                  <li key={i}>
                    {it.stageLabel}
                    {it.withinHours ? `（开始前 ${it.withinHours} 小时内）` : ""}：{it.outcomeText}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {refundGroups.customerFault.length === 0 && refundGroups.providerFault.length === 0 && (
            <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">按平台标准规则退款（未服务全额退回）</p>
          )}
          <p className="mt-2 text-xs leading-5 text-[var(--color-duo-wolf)]">
            平台抽佣 {Math.round((terms.commission?.platform ?? 0) * 100)}% · 退款由合同规则核计算（仲裁裁决额除外）· 争议处理以本协议与证据为准
            {terms.arbitrationAgreement ? " · 双方已同意仲裁条款" : ""}
          </p>
        </div>

        {/* 20% 折叠全文：完整法律文本默认收起（先转义后渲染，沿用既有安全渲染） */}
        <div className="duo-card p-5 lg:col-span-2">
          <button
            type="button"
            onClick={() => setShowFullDoc((v) => !v)}
            aria-expanded={showFullDoc}
            className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-4 py-1.5 text-sm font-medium text-[var(--color-duo-blue-ink)] shadow-sm hover:bg-[var(--color-duo-blue-mist)]"
          >
            {showFullDoc ? "收起完整法律约束全文 ▴" : "查看完整法律约束全文 ▾"}
          </button>
          {showFullDoc && (
            <div
              className="duo-rise prose-sm mt-3 max-w-none text-sm leading-6 text-[var(--color-duo-eel)] [&_h1]:text-base [&_h1]:font-bold [&_h2]:mt-4 [&_h2]:font-bold [&_h3]:mt-3 [&_h3]:font-semibold [&_li]:my-0.5 [&_p]:my-1 [&_ul]:my-1"
              dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(contract.contract_doc_markdown ?? "（暂无正文）") }}
            />
          )}
        </div>
      </section>

      {isParty && fund === "PENDING_HELD" && neg === "DRAFT" && (
        <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
          <h2 className="font-bold text-[var(--color-duo-eel)]">修改约定（限 1 次）</h2>
          <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
            {isProvider
              ? "接单要点已生成：先核对下方约定，确认无误可点「确认接单要点」；想改条件就发起一次修改约定，等下单人确认。"
              : "确认无误可直接付款到平台暂存；想调整条件可先发起一次修改约定，等服务方确认。"}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button onClick={openNegotiate} className={ghostBtn}>发起修改约定（限 1 次）</button>
            {isProvider && (
              <button onClick={() => void doConfirm("confirm")} disabled={busy === "confirm"} className={primaryBtn}>
                {busy === "confirm" ? "确认中…" : "确认接单要点"}
              </button>
            )}
            {isProvider && (demandStatus === "ASSIGNED" || demandStatus === "BOOKED") && (
              <button
                onClick={askWithdraw}
                data-testid="provider-withdraw-btn"
                className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-4 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50"
              >
                撤回接单
              </button>
            )}
            {isCustomer && (
              <button
                type="button"
                data-testid="family-review-share-btn"
                className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] bg-white px-4 py-1.5 text-sm font-bold text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)]"
                onClick={() => {
                  void fetch(`/api/contracts/${contractId}/family-review`, { method: "POST" })
                    .then((r) => (r.ok ? r.json() : null))
                    .then((j: { path?: string } | null) => {
                      if (j?.path) setFamilySharePath(j.path);
                    })
                    .catch(() => {});
                }}
              >
                <Users className="mr-1 inline size-4" aria-hidden="true" />生成子女把关链接
              </button>
            )}
            {familySharePath && (
              <span className="w-full rounded-2xl bg-[var(--color-duo-blue-mist)] px-3 py-2 text-sm text-[var(--color-duo-blue-ink)]" data-testid="family-review-link-shown">
                子女把关链接（复制发给家人，7 天有效、结案作废）：{familySharePath}
              </span>
            )}
            {isCustomer && (
              <button onClick={askPay} disabled={busy === "pay"} className={primaryBtn}>
                {busy === "pay" ? "平台暂存中…" : `同意协议并${payActionLabel(isMockPay, amountLabel)}`}
              </button>
            )}
            {isCustomer && (
              <button onClick={askCancel} disabled={busy === "cancel-demand"} className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-4 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                取消需求/订单
              </button>
            )}
          </div>
          {showNegotiate && (
            <div className="mt-4 space-y-3 rounded-2xl bg-[var(--color-duo-polar)] p-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-sm font-medium text-[var(--color-duo-wolf)]">协议金额（元）</label>
                  <input type="number" min="1" className={inputCls} value={negAmount} onChange={(e) => setNegAmount(e.target.value)} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--color-duo-wolf)]">约定开始时间</label>
                  <input type="datetime-local" className={inputCls} value={negStartsAt} onChange={(e) => setNegStartsAt(e.target.value)} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-[var(--color-duo-wolf)]">修改原因</label>
                  <input className={inputCls} placeholder="例如：议价让步" value={negReason} onChange={(e) => setNegReason(e.target.value)} />
                </div>
              </div>
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-sm font-medium text-[var(--color-duo-wolf)]">补充特别约定</label>
                  <span className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        liveNegActive
                          ? liveNeg.disconnect()
                          : void liveNeg.connect().catch(() => {})
                      }
                      aria-pressed={liveNegActive}
                      className={`inline-flex min-h-[44px] items-center rounded-full px-3 py-1 text-xs font-medium shadow-sm transition ${
                        liveNegActive
                          ? "bg-red-600 text-white hover:bg-red-700"
                          : "bg-[var(--color-duo-green)] text-neutral-900 hover:brightness-105"
                      }`}
                    >
                      {liveNegActive ? (
                        <span className="inline-flex items-center gap-1"><PhoneOff className="size-3.5" aria-hidden="true" />挂断口述</span>
                      ) : (
                        <span className="inline-flex items-center gap-1"><Phone className="size-3.5" aria-hidden="true" />语音口述微调</span>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={toggleNegVoice}
                      aria-pressed={voice.listening}
                      className={`inline-flex min-h-[44px] items-center rounded-full px-3 py-1 text-xs font-medium transition ${
                        voice.listening
                          ? "voice-listening bg-[var(--color-duo-green)] text-neutral-900"
                          : "border border-[var(--color-duo-swan)] bg-white text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)]"
                      }`}
                    >
                      <Mic className="mr-1 inline size-4" aria-hidden="true" />{voice.listening ? "正在听…" : "语音输入"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void polishNotes()}
                      disabled={polishBusy}
                      className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-blue)] px-3 py-1 text-xs font-medium text-[var(--color-duo-blue-ink)] hover:bg-[var(--color-duo-blue-mist)] disabled:opacity-50"
                    >
                      {polishBusy ? "AI 润色中…" : (<span className="inline-flex items-center gap-1"><Sparkles className="size-3.5" aria-hidden="true" />AI 一句话润色</span>)}
                    </button>
                  </span>
                </div>
                <input className={inputCls} placeholder="例如：自带工具，周六上午到场（也可语音转文字后点润色）" value={negNotes} onChange={(e) => setNegNotes(e.target.value)} />
                {polishMsg && <p className="mt-1 text-xs text-[var(--color-duo-blue-ink)]">{polishMsg}</p>}
                <LiveCallDock
                  state={liveNeg.state}
                  muted={liveNeg.muted}
                  liveConnected={liveNegConnected}
                  onToggleMute={() => liveNeg.setMuted(!liveNeg.muted)}
                  onInterrupt={() => liveNeg.interrupt()}
                  onHangup={() => liveNeg.disconnect()}
                  showCamera={false}
                  lastLine={liveNegLine}
                />
              </div>
              <div>
                <span className="block text-sm font-medium text-[var(--color-duo-wolf)]">分期验收计划</span>
                <div className="mt-2 space-y-2">
                  {negStages.map((s, i) => (
                    <div key={i} className="grid gap-2 sm:grid-cols-[1fr_90px_1fr_auto]">
                      <input className={inputCls} value={s.title} placeholder="阶段名" onChange={(e) => setNegStages((prev) => prev.map((x, xi) => (xi === i ? { ...x, title: e.target.value } : x)))} />
                      <input className={inputCls} type="number" min="1" max="99" value={s.weightPct} placeholder="权重%" onChange={(e) => setNegStages((prev) => prev.map((x, xi) => (xi === i ? { ...x, weightPct: Number(e.target.value) } : x)))} />
                      <input className={inputCls} value={s.acceptance} placeholder="验收标准" onChange={(e) => setNegStages((prev) => prev.map((x, xi) => (xi === i ? { ...x, acceptance: e.target.value } : x)))} />
                      <button
                        type="button"
                        aria-label={`删除第${i + 1}期`}
                        disabled={negStages.length <= 1}
                        onClick={() => setNegStages((prev) => prev.filter((_, xi) => xi !== i))}
                        className="inline-flex min-h-[44px] items-center rounded-lg border border-red-300 bg-white px-3 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-40"
                      >
                        删除本期
                      </button>
                    </div>
                  ))}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="neg-stage-add"
                      onClick={() => setNegStages((prev) => [...prev, { title: `新阶段${prev.length + 1}`, weightPct: 0, acceptance: "验收确认" }])}
                      className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-green)] bg-white px-3.5 text-xs font-bold text-[var(--color-duo-green-ink)] hover:bg-[var(--color-duo-green)]/10"
                    >
                      ＋ 新增阶段
                    </button>
                    <span className={`text-xs font-bold ${negStages.reduce((a, s) => a + (Number(s.weightPct) || 0), 0) === 100 ? "text-[var(--color-duo-green-ink)]" : "text-red-600"}`}>
                      权重合计 {negStages.reduce((a, s) => a + (Number(s.weightPct) || 0), 0)}%（须等于 100%）
                    </span>
                  </div>
                </div>
              </div>
              {negErr && (
                <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
                  {negErr}
                </p>
              )}
              <div className="flex gap-2">
                <button onClick={() => void submitNegotiate()} disabled={busy === "negotiate"} className={primaryBtn}>
                  {busy === "negotiate" ? "提交中…" : "提交修改（机会仅 1 次）"}
                </button>
                <button onClick={() => setShowNegotiate(false)} className={ghostBtn}>取消</button>
              </div>
            </div>
          )}
        </section>
      )}

      {isParty && fund === "PENDING_HELD" && neg === "PENDING_COUNTERPARTY_CONFIRM" && (
        <section className="rounded-2xl border border-amber-300 bg-amber-50 p-5">
          <h2 className="font-bold text-amber-900">
            {sourceMode === "A2_QUOTE" ? "服务方报价待您确认" : "等待对方确认修改约定"}
          </h2>
          {contract.modified_by === user?.id ? (
            <p className="mt-2 text-sm text-amber-900">
              {sourceMode === "A2_QUOTE"
                ? "您的报价已提交，等待买家决定（同意即按报价锁定，拒绝则合同作废、需求退回大厅）。"
                : "这是您发起的修改，请等待对方决定。您不能自行确认自己的修改。"}
            </p>
          ) : sourceMode === "A2_QUOTE" ? (
            <>
              <p className="mt-1 text-sm leading-6 text-amber-900" data-testid="a2-quote-decision">
                服务方报价 <b>¥{Number(diffs.find((x) => x.field === "amountYuan")?.after ?? terms.amountYuan ?? 0)}</b>
                （原预算 ¥{Number(diffs.find((x) => x.field === "amountYuan")?.before ?? 0)}）
                {contract.modify_reason ? ` · 报价说明：${contract.modify_reason}` : ""}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button onClick={() => void doConfirm("confirm")} disabled={busy === "confirm"} className={primaryBtn} data-testid="a2-confirm-quote">
                  {busy === "confirm" ? "锁定中…" : `同意报价并去付款 ¥${Number(diffs.find((x) => x.field === "amountYuan")?.after ?? terms.amountYuan ?? 0)}`}
                </button>
                <button
                  onClick={askReject}
                  disabled={busy === "reject"}
                  className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-4 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                  data-testid="a2-reject-quote"
                >
                  拒绝报价并释放需求
                </button>
              </div>
              <p className="mt-2 text-xs text-amber-800">同意后协议锁定，请继续完成全款付款到平台暂存；拒绝后合同作废、需求退回大厅重新匹配。</p>
            </>
          ) : (
            <>
              <p className="mt-1 text-sm text-amber-900">
                请先看上方红绿对比，然后三选一：接受修改并锁定、保持原约（按原条款锁定）、或拒绝并退回大厅重匹配。
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button onClick={() => void doConfirm("confirm")} disabled={busy === "confirm"} className={primaryBtn}>
                  {busy === "confirm" ? "锁定中…" : "接受修改并锁定"}
                </button>
                <button onClick={() => void doConfirm("keep")} disabled={busy === "keep"} className={ghostBtn}>
                  {busy === "keep" ? "处理中…" : "保持原约（按原条款锁定）"}
                </button>
                <button onClick={askReject} disabled={busy === "reject"} className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-4 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
                  拒绝并退回大厅重匹配
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {isParty && fund === "PENDING_HELD" && neg === "LOCKED" && isCustomer && (
        <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
          <h2 className="font-bold text-[var(--color-duo-eel)]">全款平台暂存</h2>
          <p className="mt-1 text-sm text-[var(--color-duo-wolf)]">
            协议已锁定。点击后按合同金额全款进入平台保障暂存，服务验收后逐期放款。
            {isMockPay && "（当前为本地测试通道，模拟付款到平台暂存不会真实扣款。）"}
            {payConfigMissing && "（正式支付通道尚未配置，请联系平台完成配置。）"}
          </p>
          <button onClick={askPay} disabled={busy === "pay"} className={`${primaryBtn} mt-3`}>
            {busy === "pay" ? "平台暂存中…" : payActionLabel(isMockPay, amountLabel)}
          </button>
        </section>
      )}

      {isParty && fund === "HELD" && escrowReceipt && <ContractEscrowReceipt receipt={escrowReceipt} />}

      {/* 批20：家庭会员双倍保障徽标（建约快照 +30 天，付款到平台暂存后至结算全程可见） */}
      {isParty && terms.householdMemberDoubleProtection === true && (
        <p className="rounded-2xl bg-[var(--color-duo-blue-mist)] px-4 py-3 text-sm font-bold leading-6 text-[var(--color-duo-blue-ink)]" data-testid="household-double-protection-badge">
          <ShieldCheck className="mr-1 inline size-4" aria-hidden="true" />家庭会员双倍意外与财产保障升级 · 质保期免费延长 +30 天
        </p>
      )}
          {/* 22B 质保返修面板归入「协议与补充项目质保」Tab（自结算区迁入，逻辑不变） */}
          {/* 批17B 质保窗：已结算且快照天数>0 时呈现徽标/返修面板（当事双方可见） */}
          {isParty && fund === "SETTLED" && warrantyDays > 0 && (
            <ContractWarrantyPanel
              contractId={contractId}
              isCustomer={isCustomer}
              isProvider={isProvider}
              warrantyDays={warrantyDays}
              expiresAtIso={warrantyExpiresAt}
            />
          )}
      </div>
      )}


      {activeTab === "fulfill" && (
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

          {/* 批19B 现场勘验补充项目单（Change Order 2.0）：服务方发起 + 买家三路透明处置 */}
          {fund === "HELD" && (isProvider || isCustomer) && (
            <section className="rounded-2xl border border-[var(--color-duo-swan)] bg-white p-4" data-testid="addendum-section">
              <h3 className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]"><Wrench className="size-4" aria-hidden="true" />现场勘验补充项目（材料/工时变更）</h3>
              {terms.materialMode && (
                <p className="mt-1 text-xs leading-5 text-[var(--color-duo-wolf)]" data-testid="addendum-material-mode-note">
                  材料模式：
                  {terms.materialMode === "inspect_first"
                    ? `先上门检测定损（预设检测费 ¥${terms.inspectionFeeYuan ?? 0}，继续修抵扣、不修仅结检测费）`
                    : terms.materialMode === "labor_only"
                      ? `纯人工安装 · 自备材料（配件错漏仍付基础检测费 ¥${terms.inspectionFeeYuan ?? 0}）`
                      : "一口价包工包料（超约补充项目须先确认）"}
                </p>
              )}
              {addendums.map((a) => {
                const aid = String(a.id ?? "");
                const status = String(a.status ?? "");
                const total = Number(a.total_extra_yuan ?? 0);
                const aiCheck = (a.ai_price_check ?? null) as { verdict?: string; note?: string } | null;
                const damage = Array.isArray(a.damage_photos) ? (a.damage_photos as string[]) : [];
                return (
                  <div key={aid} className="mt-3 rounded-2xl bg-[var(--color-duo-polar)] p-3" data-testid={`addendum-card-${aid}`}>
                    <p className="text-sm font-bold text-[var(--color-duo-eel)]">
                      补充项目 +¥{total}（工时 ¥{Number(a.extra_labor_yuan ?? 0)} + 材料 ¥{Number(a.extra_material_yuan ?? 0)}）
                      <span className="ml-2 text-xs font-medium text-[var(--color-duo-blue-ink)]" data-testid={`addendum-status-${aid}`}>
                        {status === "pending" ? "待买家确认" : status === "accepted_paid" ? "已同意并补足平台暂存" : status === "declined_inspection_settled" ? "已仅结检测费结案" : "已被拒绝"}
                      </span>
                    </p>
                    <p className="mt-1 text-sm leading-6 text-[var(--color-duo-wolf)]">{String(a.reason ?? "")}</p>
                    {damage.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {damage.map((u, i) => (
                          // eslint-disable-next-line @next/next/no-img-element -- 故障实况照 dataURL
                          <img key={`dmg-${i}`} src={u} alt="故障/现场实况" className="h-16 w-16 rounded-lg border border-[var(--color-duo-swan)] object-cover" />
                        ))}
                      </div>
                    )}
                    {aiCheck?.note && (
                      <p className="mt-1 text-xs text-[var(--color-duo-hare)]" data-testid={`addendum-ai-check-${aid}`}>
                        小票初核：{aiCheck.note}
                      </p>
                    )}
                    {isCustomer && status === "pending" && (
                      <div className="mt-2 flex flex-wrap gap-2">
                        <button
                          type="button"
                          data-testid={`addendum-accept-${aid}`}
                          disabled={busy === `addendum-respond-${aid}`}
                          className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-green)] px-4 text-sm font-bold text-neutral-900 shadow-sm active:scale-[0.98]"
                          onClick={() =>
                            setConfirmState({
                              title: "同意补充项目并补足平台暂存？",
                              body: <p className="text-sm leading-6 text-[var(--color-duo-eel)]">将补足平台暂存差额 ¥{total}，合同金额同步增加并更新全文，服务方继续服务。</p>,
                              confirmLabel: `同意补充项目并补足平台暂存差额 ¥${total}`,
                              action: () => void respondAddendumAction(aid, "accept"),
                            })
                          }
                        >
                          ✓ 同意补充项目并补足平台暂存差额 ¥{total}
                        </button>
                        {terms.materialMode === "inspect_first" && (
                          <button
                            type="button"
                            data-testid={`addendum-decline-inspection-${aid}`}
                            disabled={busy === `addendum-respond-${aid}`}
                            className="inline-flex min-h-[44px] items-center rounded-full border border-red-300 bg-white px-4 text-sm font-bold text-red-700 hover:bg-red-50 active:scale-[0.98]"
                            onClick={() =>
                              setConfirmState({
                                title: "不修了，仅结清检测费？",
                                body: (
                                  <p className="text-sm leading-6 text-[var(--color-duo-eel)]">
                                    仅放款上门检测费 ¥{terms.inspectionFeeYuan ?? 0} 给服务方，剩余已平台暂存金额 ¥{Math.max(0, Number(contract.amount ?? 0) - Number(terms.inspectionFeeYuan ?? 0))} 原路退回，本合同结案。
                                  </p>
                                ),
                                confirmLabel: `仅结清检测费 ¥${terms.inspectionFeeYuan ?? 0}`,
                                danger: true,
                                action: () => void respondAddendumAction(aid, "decline_inspection"),
                              })
                            }
                          >
                            不修了 · 仅结清上门检测费 ¥{terms.inspectionFeeYuan ?? 0}，余款原路退回
                          </button>
                        )}
                        <button
                          type="button"
                          data-testid={`addendum-reject-${aid}`}
                          disabled={busy === `addendum-respond-${aid}`}
                          className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--color-duo-swan)] bg-white px-4 text-sm font-medium text-[var(--color-duo-wolf)] active:scale-[0.98]"
                          onClick={() =>
                            setConfirmState({
                              title: "拒绝本次补充项目？",
                              body: <p className="text-sm leading-6 text-[var(--color-duo-eel)]">拒绝后按原约继续沟通；如需计较可带全套照片/小票发起争议仲裁。</p>,
                              confirmLabel: "拒绝本次补充项目",
                              action: () => void respondAddendumAction(aid, "reject"),
                            })
                          }
                        >
                          拒绝本次补充项目
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              {isProvider && (
                <div className="mt-3 space-y-2 border-t border-[var(--color-duo-swan)] pt-3" data-testid="addendum-create-form">
                  <p className="flex items-center gap-1.5 text-sm font-bold text-[var(--color-duo-eel)]"><Wrench className="size-4" aria-hidden="true" />现场勘验 · 发起补充项目/材料申请</p>
                  <div className="flex flex-wrap gap-2">
                    <label className="text-xs font-medium text-[var(--color-duo-wolf)]">
                      新增工时费（元）
                      <input type="number" min={0} inputMode="decimal" data-testid="addendum-labor-input" aria-label="新增工时费" className="mt-1 block min-h-[44px] w-36 rounded-lg border border-[var(--color-duo-swan)] px-3 text-base" value={addLabor} onChange={(e) => setAddLabor(e.target.value)} placeholder="如 80" />
                    </label>
                    <label className="text-xs font-medium text-[var(--color-duo-wolf)]">
                      新增材料费（元）
                      <input type="number" min={0} inputMode="decimal" data-testid="addendum-material-input" aria-label="新增材料费" className="mt-1 block min-h-[44px] w-36 rounded-lg border border-[var(--color-duo-swan)] px-3 text-base" value={addMaterial} onChange={(e) => setAddMaterial(e.target.value)} placeholder="如 120" />
                    </label>
                  </div>
                  <input
                    className={`${inputCls} max-w-lg`}
                    data-testid="addendum-reason-input"
                    aria-label="补充项目说明"
                    placeholder="补充项目说明：故障情况 + 外出采购规则（短途采购按实票，路程补贴封顶 ¥30）"
                    value={addReason}
                    onChange={(e) => setAddReason(e.target.value)}
                  />
                  <div className="flex flex-wrap gap-2">
                    <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)]">
                      <Camera className="size-4" aria-hidden="true" />故障实况照（至少 1 张）
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        data-testid="addendum-damage-input"
                        className="sr-only"
                        onChange={(e) => {
                          const files = Array.from(e.target.files ?? []);
                          e.target.value = "";
                          void (async () => {
                            const urls = await Promise.all(files.slice(0, 4).map((f) => downscalePhotoToDataUrl(f).catch(() => null)));
                            setAddDamagePhotos((prev) => [...prev, ...urls.filter((u): u is string => !!u)].slice(0, 4));
                          })();
                        }}
                      />
                    </label>
                    <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--color-duo-swan)] bg-white px-3.5 text-sm font-bold text-[var(--color-duo-blue-ink)]">
                      <Receipt className="size-4" aria-hidden="true" />商店小票/发票照（选填）
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        data-testid="addendum-receipt-input"
                        className="sr-only"
                        onChange={(e) => {
                          const files = Array.from(e.target.files ?? []);
                          e.target.value = "";
                          void (async () => {
                            const urls = await Promise.all(files.slice(0, 4).map((f) => downscalePhotoToDataUrl(f).catch(() => null)));
                            setAddReceiptPhotos((prev) => [...prev, ...urls.filter((u): u is string => !!u)].slice(0, 4));
                          })();
                        }}
                      />
                    </label>
                    <span className="text-xs text-[var(--color-duo-hare)]">故障照 {addDamagePhotos.length}/4 · 小票 {addReceiptPhotos.length}/4</span>
                  </div>
                  <button
                    type="button"
                    data-testid="addendum-submit-btn"
                    disabled={busy === "addendum-create" || addDamagePhotos.length === 0}
                    onClick={() => void submitAddendum()}
                    className="inline-flex min-h-[44px] items-center rounded-full bg-[var(--color-duo-blue)] px-4 text-sm font-bold text-white shadow-sm disabled:opacity-50 active:scale-[0.98]"
                  >
                    {busy === "addendum-create" ? "提交中…" : "提交补充项目申请（通知买家确认）"}
                  </button>
                  {addDamagePhotos.length === 0 && <p className="text-xs text-[var(--color-duo-hare)]">上传至少 1 张故障/现场实况照片后可提交。</p>}
                </div>
              )}
            </section>
          )}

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
      )}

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

      {activeTab === "safety" && (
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
      )}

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
  );
}
