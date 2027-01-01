"use client";

import { createContext, useContext, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { useSession } from "@/components/SessionProvider";
import type { useVoiceConversation } from "@/adapters/ai/voice/useVoiceConversation";
import type { useGeminiLiveSession } from "@/lib/live/useGeminiLiveSession";
import type { buildRefundGroups } from "@/lib/contract/refund-display";
import type { NegotiatePatchDelta } from "@/base/live/tools";

export type ContractSessionUser = ReturnType<typeof useSession>["user"];
export type ContractVoice = ReturnType<typeof useVoiceConversation>;
export type ContractLiveNeg = ReturnType<typeof useGeminiLiveSession>;
export type ContractRefundGroups = ReturnType<typeof buildRefundGroups>;
export interface ContractRow {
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
export interface MilestoneRow {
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
export interface ReviewInfo {
  myRating: number | null;
  peerSubmitted: boolean;
  onWall: boolean;
  peerReplyOnMine: string | null;
}
export interface SplitRow {
  id: number;
  receiver_type: string;
  split_amount: number;
  status: string | null;
}
export interface TermsShape {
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
  /** 第5刀到场健康初态（与 arrival-health 写入四字段对齐；第2-1A刀补读侧类型）。 */
  eldercareArrivalHealth?: { confirmed: boolean; confirmedAt: string; by: string; photoUrl?: string | null };
  generatedBy?: string;
  arbitrationAgreement?: boolean;
  customNotes?: string | null;
  area?: string | null;
}

export interface InspectHint {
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
export function toDatetimeLocalValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p2 = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

export function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 安全 Markdown 渲染：先全量转义，再只放行自生成标签（标题/粗体/列表/段落）——无 XSS 面。 */
export function renderMarkdownSafe(md: string): string {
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

export const inputCls =
  "w-full rounded-lg border border-[var(--color-duo-swan)] px-3 py-2 text-base focus:border-[var(--color-duo-blue)] focus:outline-none";
export const primaryBtn =
  "inline-flex min-h-[44px] items-center justify-center rounded-full bg-[var(--color-duo-green)] shadow-sm px-5 py-2 text-sm font-medium text-neutral-900 hover:brightness-105 disabled:opacity-50 active:scale-[0.98]";
export const ghostBtn =
  "rounded-full border border-[var(--color-duo-swan)] bg-white px-4 py-1.5 text-sm min-h-[44px] inline-flex items-center text-[var(--color-duo-wolf)] hover:bg-[var(--color-duo-polar)] disabled:opacity-50";

export interface FeeWaiverPreviewState {
  available: boolean; discountPct: number | null; estimatedDiscountYuan: number | null;
  waiverCardAvailable: boolean; isDirectContract: boolean;
}

export interface ContractConfirmState {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  action: () => void;
}

/** 全站重整第 6 批：主组件状态/动作/派生值的统一通道（面板经 useContractBag 消费，prop 钻取归零）。 */
export interface ContractBag {
  contract: ContractRow;
  setContract: Dispatch<SetStateAction<ContractRow | null>>;
  demandStatus: string | null;
  setDemandStatus: Dispatch<SetStateAction<string | null>>;
  demandProtocolId: string | null;
  setDemandProtocolId: Dispatch<SetStateAction<string | null>>;
  sosSent: boolean;
  setSosSent: Dispatch<SetStateAction<boolean>>;
  rideChecked: boolean;
  setRideChecked: Dispatch<SetStateAction<boolean>>;
  tabOverride: "fulfill" | "protocol" | "chat" | "safety" | null;
  setTabOverride: Dispatch<SetStateAction<"fulfill" | "protocol" | "chat" | "safety" | null>>;
  chatUnread: number;
  setChatUnread: Dispatch<SetStateAction<number>>;
  etaInfo: { steps: Array<{ key: string; label: string; state: string; detail?: string }>; distanceBandLabel: string | null; etaMinutes: number | null; etaClock: string | null } | null;
  setEtaInfo: Dispatch<SetStateAction<{ steps: Array<{ key: string; label: string; state: string; detail?: string }>; distanceBandLabel: string | null; etaMinutes: number | null; etaClock: string | null } | null>>;
  sopGuide: { tools: string[]; steps: string[]; tips: string[]; source?: string } | null;
  setSopGuide: Dispatch<SetStateAction<{ tools: string[]; steps: string[]; tips: string[]; source?: string } | null>>;
  sopChecked: Record<string, boolean>;
  setSopChecked: Dispatch<SetStateAction<Record<string, boolean>>>;
  sosCardText: string | null;
  setSosCardText: Dispatch<SetStateAction<string | null>>;
  demandTitle: string;
  setDemandTitle: Dispatch<SetStateAction<string>>;
  milestones: MilestoneRow[];
  setMilestones: Dispatch<SetStateAction<MilestoneRow[]>>;
  reviewInfo: ReviewInfo;
  setReviewInfo: Dispatch<SetStateAction<ReviewInfo>>;
  myReviewState: "none" | "blind" | "done";
  setMyReviewState: Dispatch<SetStateAction<"none" | "blind" | "done">>;
  reviewUnlockAt: string | null;
  setReviewUnlockAt: Dispatch<SetStateAction<string | null>>;
  reviewCooldown: boolean;
  setReviewCooldown: Dispatch<SetStateAction<boolean>>;
  familySharePath: string;
  setFamilySharePath: Dispatch<SetStateAction<string>>;
  splits: SplitRow[];
  setSplits: Dispatch<SetStateAction<SplitRow[]>>;
  names: Record<string, string>;
  setNames: Dispatch<SetStateAction<Record<string, string>>>;
  trustUserId: string | null;
  setTrustUserId: Dispatch<SetStateAction<string | null>>;
  exactAddressShow: string | null;
  setExactAddressShow: Dispatch<SetStateAction<string | null>>;
  onlineOnlyShow: boolean;
  setOnlineOnlyShow: Dispatch<SetStateAction<boolean>>;
  publicAreaShow: string | null;
  setPublicAreaShow: Dispatch<SetStateAction<string | null>>;
  addressHidden: boolean;
  setAddressHidden: Dispatch<SetStateAction<boolean>>;
  blockedIds: string[];
  setBlockedIds: Dispatch<SetStateAction<string[]>>;
  escrowReceipt: { channel: string | null; amount: number | null; provider_payment_id: string | null; created_at: string } | null;
  setEscrowReceipt: Dispatch<SetStateAction<{ channel: string | null; amount: number | null; provider_payment_id: string | null; created_at: string } | null>>;
  arrivalConfirmedAt: string | null;
  setArrivalConfirmedAt: Dispatch<SetStateAction<string | null>>;
  arrivalCodeShow: string | null;
  setArrivalCodeShow: Dispatch<SetStateAction<string | null>>;
  arrivalDistanceM: number | null;
  setArrivalDistanceM: Dispatch<SetStateAction<number | null>>;
  arrivalCodeInput: string;
  setArrivalCodeInput: Dispatch<SetStateAction<string>>;
  elderHealth: { confirmed: boolean; photoUrl: string | null };
  setElderHealth: Dispatch<SetStateAction<{ confirmed: boolean; photoUrl: string | null }>>;
  proofGallery: Record<string, { images: string[]; description: string }>;
  setProofGallery: Dispatch<SetStateAction<Record<string, { images: string[]; description: string }>>>;
  lightboxUrl: string | null;
  setLightboxUrl: Dispatch<SetStateAction<string | null>>;
  revisionTarget: MilestoneRow | null;
  setRevisionTarget: Dispatch<SetStateAction<MilestoneRow | null>>;
  revisionText: string;
  setRevisionText: Dispatch<SetStateAction<string>>;
  revisionBusy: boolean;
  setRevisionBusy: Dispatch<SetStateAction<boolean>>;
  payChannels: Array<{ channel: string; label: string }>;
  setPayChannels: Dispatch<SetStateAction<Array<{ channel: string; label: string }>>>;
  feeWaiverPreview: FeeWaiverPreviewState | null;
  setFeeWaiverPreview: Dispatch<SetStateAction<FeeWaiverPreviewState | null>>;
  feeWaiverOn: boolean;
  setFeeWaiverOn: Dispatch<SetStateAction<boolean>>;
  cancelWaiverOn: boolean;
  setCancelWaiverOn: Dispatch<SetStateAction<boolean>>;
  loading: boolean;
  setLoading: Dispatch<SetStateAction<boolean>>;
  err: string;
  setErr: Dispatch<SetStateAction<string>>;
  busy: string;
  setBusy: Dispatch<SetStateAction<string>>;
  confirmState: ContractConfirmState | null;
  setConfirmState: Dispatch<SetStateAction<ContractConfirmState | null>>;
  nowMs: number;
  setNowMs: Dispatch<SetStateAction<number>>;
  showNegotiate: boolean;
  setShowNegotiate: Dispatch<SetStateAction<boolean>>;
  showFullDoc: boolean;
  setShowFullDoc: Dispatch<SetStateAction<boolean>>;
  inspectBusyId: string;
  setInspectBusyId: Dispatch<SetStateAction<string>>;
  inspectResults: Record<string, InspectHint>;
  setInspectResults: Dispatch<SetStateAction<Record<string, InspectHint>>>;
  negAmount: string;
  setNegAmount: Dispatch<SetStateAction<string>>;
  negStartsAt: string;
  setNegStartsAt: Dispatch<SetStateAction<string>>;
  negNotes: string;
  setNegNotes: Dispatch<SetStateAction<string>>;
  negReason: string;
  setNegReason: Dispatch<SetStateAction<string>>;
  polishBusy: boolean;
  setPolishBusy: Dispatch<SetStateAction<boolean>>;
  polishMsg: string;
  setPolishMsg: Dispatch<SetStateAction<string>>;
  negStages: Array<{ title: string; weightPct: number; acceptance: string }>;
  setNegStages: Dispatch<SetStateAction<Array<{ title: string; weightPct: number; acceptance: string }>>>;
  negErr: string;
  setNegErr: Dispatch<SetStateAction<string>>;
  submitNotes: Record<string, string>;
  setSubmitNotes: Dispatch<SetStateAction<Record<string, string>>>;
  cleanupConfirmed: Record<string, boolean>;
  setCleanupConfirmed: Dispatch<SetStateAction<Record<string, boolean>>>;
  proofImages: Record<string, string[]>;
  setProofImages: Dispatch<SetStateAction<Record<string, string[]>>>;
  fulfillErrs: Record<string, string>;
  setFulfillErrs: Dispatch<SetStateAction<Record<string, string>>>;
  liveNegLine: string | null;
  setLiveNegLine: Dispatch<SetStateAction<string | null>>;
  myRating: number;
  setMyRating: Dispatch<SetStateAction<number>>;
  reviewDims: { punctuality: number | null; professionalism: number | null; cleanliness: number | null };
  setReviewDims: Dispatch<SetStateAction<{ punctuality: number | null; professionalism: number | null; cleanliness: number | null }>>;
  myComment: string;
  setMyComment: Dispatch<SetStateAction<string>>;
  myPrivateNote: string;
  setMyPrivateNote: Dispatch<SetStateAction<string>>;
  contractId: string;
  user: ContractSessionUser;
  voice: ContractVoice;
  liveNeg: ContractLiveNeg;
  liveNegActive: boolean;
  liveNegConnected: boolean;
  toggleNegVoice: () => void;
  applyNegotiatePatch: (patch: NegotiatePatchDelta) => void;
  loadAll: () => Promise<void>;
  terms: TermsShape;
  isEldercare: boolean;
  isCustomer: boolean;
  isProvider: boolean;
  isParty: boolean;
  isDev: boolean;
  isMockPay: boolean;
  payConfigMissing: boolean;
  amountLabel: string;
  refundGroups: ContractRefundGroups;
  deadlineMs: number | null;
  nextAdvance: Record<string, string>;
  advanceLabel: Record<string, string>;
  nextStatus: string | undefined;
  act: (label: string, fn: () => Promise<{ ok: boolean; msg: string }>) => Promise<void>;
  postJson: (path: string, body: unknown, method?: string) => Promise<{ ok: boolean; status: number; json: { error?: string; message?: string; reason?: string; detail?: string; code?: string; unlockAt?: string } }>;
  submitReschedule: (atLocal: string, reasonText: string, useWaiverCard?: boolean) => Promise<boolean>;
  respondReschedule: (action: "agree" | "reject") => Promise<void>;
  openNegotiate: () => void;
  submitNegotiate: () => Promise<void>;
  polishNotes: () => Promise<void>;
  doConfirm: (action: "confirm" | "reject" | "keep") => Promise<void>;
  doPay: () => Promise<void>;
  doDevExpire: () => Promise<void>;
  advance: (nextStatus: string) => Promise<void>;
  submitMilestone: (row: MilestoneRow) => Promise<void>;
  pickProofImages: (rowId: string, files: FileList | null) => Promise<void>;
  submitRevision: () => Promise<void>;
  releaseMilestone: (row: MilestoneRow) => Promise<void>;
  inspectMilestone: (row: MilestoneRow) => Promise<void>;
  cancelDemand: () => Promise<void>;
  submitReview: () => Promise<void>;
  askPay: () => void;
  askRelease: (m: MilestoneRow) => void;
  askReject: () => void;
  askCancel: () => void;
  doWithdraw: () => Promise<void>;
  askWithdraw: () => void;
  doConfirmArrival: () => Promise<void>;
  askBlockOther: () => void;
  doSos: (silentMode?: boolean) => Promise<void>;
  askSos: () => void;
  fund: string;
  otherPartyId: string | null;
  blockedEither: boolean;
  chatLocked: boolean;
  rideDurationMinutes: number | null;
  rideOverdue: boolean;
  warrantyDays: number;
  warrantyExpiresAt: string | null;
  neg: string;
  diffs: Array<{ field: string; label: string; before: unknown; after: unknown; changeType: string }>;
  myReview: { rating: number } | undefined;
  reviewCooldownActive: boolean;
  reviewUnlockClock: string;
  STEP_LABELS: string[];
  anyReleased: boolean;
  allReleased: boolean;
  stepCurrent: number;
  sourceMode: string | undefined;
  versionLabel: string;
  sourceLabel: string;
  fmtStamp: (iso?: string | null) => string | null;
  nextHint: string;
  displayMilestones: MilestoneRow[];
  fulfillRank: number;
  primarySituation: { tab: "fulfill" | "protocol" | "chat" | "safety"; title: string; desc: string; cta: string };
  activeTab: "fulfill" | "protocol" | "chat" | "safety";
  setActiveTab: (tab: "fulfill" | "protocol" | "chat" | "safety") => void;
}

const ContractBagContext = createContext<ContractBag | null>(null);
export { ContractBagContext };

export function useContractBag(): ContractBag {
  const ctx = useContext(ContractBagContext);
  if (!ctx) throw new Error("ContractBagContext missing");
  return ctx;
}
