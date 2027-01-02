/**
 * 小肥肥 AI 管家（/concierge）第 1 切片共享类型。
 * 六圈定位：L1 触达（对话工作台）+ L3 会话理解层（复用 publish-interpret 装配）。
 * 宪法对照：#2 接口保守（只复用现有 interpret/demands/household 接口，不新增表）；
 * #8 隐私（家庭摘要入模前脱敏）；#10 降级（流式不可用回落模板回复，接口永不挂死）。
 */
import type {
  DraftField,
  GuidedField,
  LiveProtocolPreview,
  SuggestedStage,
  TalkDraft,
} from "@/base/order/publish-draft";
import type { SharedAssetKey } from "@/lib/household/core";

export type ButlerMood = "idle" | "listening" | "working" | "ready";

/** 房间页签：主线对话 / 主动灵感 / 长期委托 / 动态简报 / 家庭空间（第 4 切片）/ 家庭记忆（移动端直达，桌面常驻侧栏）。 */
export type ConciergeTab = "chat" | "ideas" | "goals" | "feed" | "spaces" | "memory";

export type { ConciergeIdea } from "@/base/concierge/proactive-engine";
/** 第 5 切片：工具推理环轨迹行与蒸馏备忘条目（纯核 harness 真源）。 */
export type { DistilledMemoryItem, ToolTraceStep } from "@/base/concierge/harness";
import type { DistilledMemoryItem, ToolTraceStep } from "@/base/concierge/harness";
import type { PublicImpactStats } from "@/base/concierge/space-projector";
export type { PublicImpactStats, PublicSharedSpaceSnapshot } from "@/base/concierge/space-projector";

/** 共享协办空间行（登录私密面精简形，含 token 仅本人可见）。 */
export interface ConciergeSharedSpaceLite {
  id: string;
  title: string;
  butlerName: string;
  shareToken: string;
  householdGroupId: string | null;
  includeUpcomingGoals: boolean;
  includeActiveProgress: boolean;
  includeImpactStats: boolean;
  status: string;
  viewCount: number;
  createdAt: string;
  updatedAt: string;
}

/** 家庭组基础信息（私密面：成员数/本人角色/邀请码供同家庭拉新）。 */
export interface SharedSpaceHouseholdInfo {
  groupId: string;
  name: string;
  memberCount: number;
  myRole: string | null;
  inviteCode: string;
}

/** 同家庭/本人协同合同摘要（私密面，可带合同直达；公开面严禁出现）。 */
export interface HouseholdContractLite {
  contractId: string;
  demandId: string | null;
  title: string;
  categoryName: string;
  amountYuan: number | null;
  fundStatus: string;
  counterpartyName: string;
  settledAt: string | null;
}

/** 私密工作台聚合（GET /api/concierge/spaces 响应）。 */
export interface PrivateSpaceWorkspace {
  stats: PublicImpactStats | null;
  spaces: ConciergeSharedSpaceLite[];
  household: SharedSpaceHouseholdInfo | null;
  householdContracts: HouseholdContractLite[];
}

export interface HistoryItem {
  role: "user" | "assistant";
  content: string;
}

/** 参考预估价精简形（服务端 suggestPrice 全量结果的前端子集，保持同源口径）。 */
export interface PriceSuggestionLite {
  minYuan: number;
  maxYuan: number;
  recommendedYuan: number;
  floorYuan: number;
  basis: string[];
  tierLabel?: string;
}

/** 服务需求结构化动作（微卡片/委托审批卡渲染源，与 interpret 装配字段同构）。 */
export interface DemandActionPayload {
  draft: TalkDraft;
  missing: DraftField[];
  question: string | null;
  guidedFields: GuidedField[];
  suggestedStages?: SuggestedStage[];
  liveProtocolPreview?: LiveProtocolPreview | null;
  smartPromises?: string[];
  priceSuggestion?: PriceSuggestionLite | null;
}

/** 家庭长期偏好记忆建议（对应 shared_assets 白名单键）。 */
export interface MemorySuggestion {
  key: SharedAssetKey;
  label: string;
  value: string;
}

/** 代谈候选（服务端脱敏：仅昵称/头像预设/布尔资质/信用/报价，绝无证件与联系方式）。 */
export interface CandidateQuoteLite {
  quoteId: string;
  providerId: string;
  displayName: string;
  avatarPreset?: string;
  quoteAmount: number;
  verified: boolean;
  hasPoliceClearance: boolean;
  verifiedGender?: "male" | "female" | null;
  creditScore: number;
  isFixedProvider: boolean;
  householdServiceCount: number;
  note?: string;
  score: number;
  reasons: string[];
  /** 第2切片软特质徽章（公开非敏标签，最多 3 枚；无画像为空数组）。 */
  softTags?: string[];
  /** 第2切片一句话脱敏画像摘要（已 PII 清洗；无则 null）。 */
  aiSummary?: string | null;
}

/** 后台代谈候选审批卡负载（ranked[0] 为主推，candidates 为全序对比列表）。 */
export interface CandidateApprovalPayload {
  demandId: string;
  demandTitle: string;
  candidates: CandidateQuoteLite[];
  topQuoteId: string;
  quoteCount: number;
  /** 第2切片反先发偏差善意提示（满足条件时非空，不阻断锁单）。 */
  waitHint?: string | null;
}

/** 待托管付款合同卡负载（覆盖 Mode A 直签与 Mode B 选标成约）。 */
export interface ContractReadyPayload {
  contractId: string;
  demandId?: string | null;
  demandTitle: string;
  amountYuan: number;
  paymentDeadline?: string | null;
  counterpartyName: string;
}

/** 对话内周期委托保存建议（第 3 切片：detectRecurringGoalIntent 命中时一键保存）。 */
export interface GoalSaveSuggestionPayload {
  cadence: "weekly" | "biweekly" | "monthly" | "quarterly";
  preferredWeekday: number | null;
  preferredTimeSlot: string;
  title: string;
  category: string;
  categoryName: string;
  budgetYuan: number | null;
}

/** 长期委托到期提案卡负载（巡检幂等推入主线，用户确认后才按老样子发单）。 */
export interface GoalDueProposalPayload {
  goalId: string;
  title: string;
  category: string;
  categoryName: string;
  cadence: "weekly" | "biweekly" | "monthly" | "quarterly";
  preferredWeekday: number | null;
  preferredTimeSlot: string;
  budgetYuan: number | null;
  nextRunAt: string;
  preferFixedProvider: boolean;
  cycleKey: string;
  draft: TalkDraft;
  priceSuggestion?: PriceSuggestionLite | null;
}

/** 长期委托行（前端精简形，与 concierge_goals 列同构）。 */
export interface ConciergeGoalLite {
  id: string;
  title: string;
  category: string;
  categoryName: string;
  cadence: GoalSaveSuggestionPayload["cadence"];
  preferredWeekday: number | null;
  preferredTimeSlot: string;
  budgetYuan: number | null;
  area: string | null;
  note: string | null;
  preferFixedProvider: boolean;
  status: "active" | "paused";
  nextRunAt: string;
  lastProposedCycle: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 平台既有周期续约计划只读行（recurring_plans，Goals 面板分区展示）。 */
export interface RecurringPlanLite {
  id: string;
  title: string;
  category: string;
  frequency: string;
  totalCycles: number;
  completedCycles: number;
  amountPerCycle: number;
  nextRunAt: string | null;
  status: string;
}

/** SSE action 事件负载：需求动作与记忆建议可并行出现（第 2 切片增两类后台卡，第 3 切片增长期委托两类卡）。 */
export interface ConciergeActionPayload {
  demand?: DemandActionPayload | null;
  memorySuggestion?: MemorySuggestion | null;
  candidateApproval?: CandidateApprovalPayload | null;
  contractReady?: ContractReadyPayload | null;
  goalSaveSuggestion?: GoalSaveSuggestionPayload | null;
  goalDueProposal?: GoalDueProposalPayload | null;
  /** 第 5 切片：本轮真实工具查阅轨迹（随 action 落云，刷新后胶囊仍可展开）。 */
  toolTrace?: ToolTraceStep[] | null;
}

export interface ConciergeMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  ts: number;
  action?: ConciergeActionPayload | null;
  /** 第 5 切片：本条回复触发的真实工具查阅轨迹（气泡下方折叠胶囊数据源）。 */
  toolTrace?: ToolTraceStep[] | null;
}

export interface SideTopic {
  id: string;
  title: string;
  sourceMessageId: string | null;
  messages: ConciergeMessage[];
  createdAt: number;
  /** 云端线程 id（登录同步后回填，游客本地话题为 null）。 */
  cloudThreadId?: string | null;
}

export interface ConciergeChatRequest {
  message: string;
  history: HistoryItem[];
  currentDraft?: TalkDraft | null;
  guidedFields?: GuidedField[];
  butlerName?: string;
  householdSummary?: Record<string, string> | null;
}

export interface ConciergePersistedState {
  version: 1;
  butlerName: string;
  messages: ConciergeMessage[];
  sideTopics: SideTopic[];
  currentDraft: TalkDraft;
  guidedFields: GuidedField[];
  householdGroupId: string | null;
  /** 第 2 切片：优先匹配家庭固定熟人开关（云端 concierge_workspaces 同名列真源）。 */
  preferFixedProvider: boolean;
  /** 云端主线线程 id（登录水合后回填，游客为 null）。 */
  mainThreadId: string | null;
}

/** 云端消息行（GET /api/concierge/state 下发形；system_event 为后台事件卡）。 */
export interface ConciergeCloudMessage {
  id: string;
  threadId: string;
  role: "user" | "assistant" | "system_event";
  content: string;
  cardType: string | null;
  cardPayload:
    | ConciergeActionPayload
    | CandidateApprovalPayload
    | ContractReadyPayload
    | GoalDueProposalPayload
    | GoalSaveSuggestionPayload
    | Record<string, unknown>
    | null;
  sourceEventKey: string | null;
  createdAt: string;
}

/** 云端线程行（含其消息记录，按时间升序）。 */
export interface ConciergeCloudThread {
  id: string;
  kind: "main" | "side";
  title: string;
  sourceDemandId: string | null;
  createdAt: string;
  updatedAt: string;
  messages: ConciergeCloudMessage[];
}

/** 云端完整工作台状态（GET /api/concierge/state 响应）。 */
export interface ConciergeCloudState {
  butlerName: string;
  preferFixedProvider: boolean;
  householdGroupId: string | null;
  currentDraft: TalkDraft | null;
  guidedFields: GuidedField[];
  mainThreadId: string | null;
  threads: ConciergeCloudThread[];
  /** 第 5 切片：自动蒸馏习惯备忘（concierge_workspaces.distilled_memory）。 */
  distilledMemory?: DistilledMemoryItem[];
  /** 第 5 切片：长对话折叠摘要（concierge_workspaces.compacted_summary）。 */
  compactedSummary?: string | null;
}

export const DEFAULT_BUTLER_NAME = "小肥肥";

export function sanitizeButlerName(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_BUTLER_NAME;
  const cleaned = raw.trim().slice(0, 12);
  return cleaned.length > 0 ? cleaned : DEFAULT_BUTLER_NAME;
}
