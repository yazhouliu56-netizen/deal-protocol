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

export type ConciergeTab = "chat" | "feed" | "memory";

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

/** SSE action 事件负载：需求动作与记忆建议可并行出现。 */
export interface ConciergeActionPayload {
  demand?: DemandActionPayload | null;
  memorySuggestion?: MemorySuggestion | null;
}

export interface ConciergeMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  ts: number;
  action?: ConciergeActionPayload | null;
}

export interface SideTopic {
  id: string;
  title: string;
  sourceMessageId: string | null;
  messages: ConciergeMessage[];
  createdAt: number;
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
}

export const DEFAULT_BUTLER_NAME = "小肥肥";

export function sanitizeButlerName(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_BUTLER_NAME;
  const cleaned = raw.trim().slice(0, 12);
  return cleaned.length > 0 ? cleaned : DEFAULT_BUTLER_NAME;
}
