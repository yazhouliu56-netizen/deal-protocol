/**
 * 会话发单解释器纯层（TalkPublish R2c）。
 *
 * 六圈定位：增长圈 × 体验圈；不碰交易圈与治理语义。
 * 宪法对照：#10（LLM 不可用 → nextQuestion 规则追问，路由内降级永不 503）；
 * 红线零品类硬编码（category 自由文本）。
 *
 * Pure + unit-testable; no runtime imports.
 */
import {
  applyPhotoEvidence,
  buildDomainProfile,
  buildGuidedFields,
  buildLiveProtocolPreview,
  extractGuidedValue,
  mergeDraft,
  missingOf,
  nextQuestion,
  normalizeDomainProfile,
  normalizeDraft,
  normalizeGuidedFields,
  normalizeLiveProtocolPreview,
  normalizeSuggestedStages,
  resolveIndustryGuide,
  type DomainProfile,
  type DraftField,
  type GuidedField,
  type LiveProtocolPreview,
  type SuggestedStage,
  type TalkDraft,
} from "../order/publish-draft.ts";

export const INTERPRET_MAX_TEXT = 800;
export const INTERPRET_MAX_PHOTOS = 3;

export function interpretSystemPrompt(): string {
  return [
    "你是 OTO 本地生活发单助手。把用户的口语需求抽成 JSON 草稿，只回 JSON：",
    '{"category":"服务品类（如上门做饭）","time":"时间（如明天上午10点）","area":"地点","budgetYuan":数字,"note":"补充要求","domainProfile":{"scene":"行业场景名","focusTags":["风控侧重点标签"]},"guidedFields":[{"key":"字段键","question":"引导问题","options":["快捷选项"],"required":true,"value":"已提取值或空","widget":"chips|toggle|number_step|stage_ratio|time_slot 之一，可缺省"}],"suggestedStages":[{"title":"阶段名","weightPct":数字,"acceptance":"验收标准"}],"liveProtocolPreview":{"title":"协议标题","responsibilities":["双方权责要点"],"acceptanceRules":["验收规则"],"breachNotes":["违约保障要点"]}}',
    "缺项留空字符串、budget 缺失填 0；不要 markdown；guidedFields 按行业给 2~4 个最关键问题（options 可空数组），suggestedStages 给 1~3 期且权重合计 100。",
  ].join("\n");
}

/** 用户轮文本拼装（含历史，新轮在后）。 */
export function buildUserText(history: string[], latest: string): string {
  return [...history, latest]
    .map((s) => (typeof s === "string" ? s.trim() : ""))
    .filter(Boolean)
    .join("\n")
    .slice(0, INTERPRET_MAX_TEXT);
}

/** 毒丸围栏：LLM JSON → 草稿（非法回 null，调用方走空补丁合并）。 */
export function parseInterpretJson(raw: string): TalkDraft | null {
  try {
    const data = JSON.parse(raw) as unknown;
    if (!data || typeof data !== "object") return null;
    const d = normalizeDraft(data);
    if (!d.category && !d.time && !d.area && d.budgetYuan <= 0 && !d.note) return null;
    return d;
  } catch {
    return null;
  }
}

export interface InterpretAssembly {
  draft: TalkDraft;
  missing: DraftField[];
  question: string | null;
  source: "llm" | "rules";
  /** 5A 升维输出（行业画像/引导问题/推荐阶段/实时预览；LLM 优先，规则兜底恒有）。 */
  domainProfile: DomainProfile;
  guidedFields: GuidedField[];
  suggestedStages: SuggestedStage[];
  liveProtocolPreview: LiveProtocolPreview;
}

/**
 * 纯装配：prev + 本轮补丁 + 照片事实 → 结果（含追问与 5A 升维输出）。
 * extrasRaw 为 LLM 原始 JSON 对象（可缺省）；任何非法字段由 publish-draft 围栏丢弃回落行业规则。
 */
export function assembleInterpret(
  prev: TalkDraft,
  patch: TalkDraft | null,
  photoFacts: string[],
  extrasRaw?: unknown,
  guidedStatus?: GuidedField[] | null,
  lastAskedText?: string | null,
): InterpretAssembly {
  const draft = mergeDraft(prev, patch ?? { category: "", time: "", area: "", budgetYuan: 0, note: "" }, photoFacts);
  const missing = missingOf(draft);
  const corpus = `${draft.category} ${draft.note} ${draft.area}`;
  const guide = resolveIndustryGuide(corpus);
  const extras = (extrasRaw && typeof extrasRaw === "object" ? extrasRaw : {}) as Record<string, unknown>;
  const domainProfile = normalizeDomainProfile(extras.domainProfile) ?? buildDomainProfile(draft, guide);
  const guidedBase = normalizeGuidedFields(extras.guidedFields) ?? buildGuidedFields(draft, guide);
  // 8A 单一数据源：客户端已确认值按 key 优先保留（LLM 每轮整表重写也不得覆盖），
  // 空缺值再用语料子串规则兜底抽取——芯片答案不再靠 LLM 自觉回填。
  const clientConfirmed = new Map(
    (guidedStatus ?? []).filter((g) => g.value).map((g) => [g.key, g.value] as const),
  );
  const fullCorpus = `${draft.category} ${draft.note} ${draft.area} ${draft.time}`;
  const guided0 = guidedBase.map((g) => {
    const confirmed = clientConfirmed.get(g.key);
    if (confirmed) return { ...g, value: confirmed };
    if (!g.value) {
      const extracted = extractGuidedValue(g.options, fullCorpus);
      if (extracted) return { ...g, value: extracted };
    }
    return g;
  });
  const stages0 =
    normalizeSuggestedStages(extras.suggestedStages) ?? guide.stages.map((s) => ({ ...s }));
  const preview0 =
    normalizeLiveProtocolPreview(extras.liveProtocolPreview) ??
    buildLiveProtocolPreview(draft, guide, stages0);
  // 6 批拍照联动：有照片事实时，现场特征进引导项、对比照要求进每期验收与预览规则（规则/LLM 两路皆生效）。
  const { guidedFields, suggestedStages, liveProtocolPreview } = applyPhotoEvidence({
    guidedFields: guided0,
    suggestedStages: stages0,
    liveProtocolPreview: preview0,
    photoFacts,
  });
  return {
    draft,
    missing,
    question: nextQuestion(missing, guidedFields, lastAskedText),
    source: patch ? "llm" : "rules",
    domainProfile,
    guidedFields,
    suggestedStages,
    liveProtocolPreview,
  };
}
