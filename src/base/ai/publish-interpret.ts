/**
 * 会话发单解释器纯层（TalkPublish R2c）。
 *
 * 六圈定位：增长圈 × 体验圈；不碰交易圈与治理语义。
 * 宪法对照：#10（LLM 不可用 → nextQuestion 规则追问，路由内降级永不 503）；
 * 红线零品类硬编码（category 自由文本）。
 *
 * Pure + unit-testable; 结构真源为 Canonical Schema（LLM 只填值，根治第 2 刀）。
 */
import {
  applyPhotoEvidence,
  buildDomainProfile,
  buildGuidedFields,
  buildLiveProtocolPreview,
  cleanGuidedLabel,
  dedupeGuidedFields,
  emptyDraft,
  extractGuidedValue,
  hasComplexitySignals,
  inferGuidedStep,
  mergeDraft,
  missingOf,
  nextQuestion,
  scrubPatchForSwitch,
  normalizeDomainProfile,
  normalizeDraft,
  parseDurationMinutes,
  scrubStaleDurationFromNote,
  semanticSlotOf,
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
import { resolveCanonicalCategory } from "../order/canonical-categories.ts";
import { getCategorySchema, projectCategoryToGuidedFields } from "../order/category-schemas/index.ts";

export const INTERPRET_MAX_TEXT = 800;
export const INTERPRET_MAX_PHOTOS = 3;

/** 提示词冻结槽位清单项（结构由 Canonical Schema 决定，LLM 只准按 key 回填 value）。 */
export interface InterpretSlotHint {
  key: string;
  label: string;
  options: readonly string[];
}

/** 全链路交付方式：online 纯线上交付 / onsite 线下上门 / buddy 互助搭子。 */
export type DeliveryMode = "online" | "onsite" | "buddy";

export function interpretSystemPrompt(slots?: readonly InterpretSlotHint[] | null, deliveryMode?: DeliveryMode | null): string {
  const hasSlots = !!(slots && slots.length > 0);
  const lines = [
    "你是 OTO 本地生活发单助手。把用户的口语需求抽成 JSON 草稿，只回 JSON：",
    '{"category":"服务品类（如上门做饭）","time":"时间（如明天上午10点）","area":"地点","budgetYuan":数字,"note":"补充要求","intentAction":"continue（用户明显换成另一个独立服务品类时填 switch_demand，此时 category 填新品类、其余字段一律留空，绝不要把新品类名填进 area 或 note）","domainProfile":{"scene":"行业场景名","focusTags":["风控侧重点标签"]},"guidedFields":[{"key":"字段键","question":"引导问题","options":["快捷选项"],"required":true,"value":"已提取值或空","widget":"chips|toggle|number_step|stage_ratio|time_slot 之一，可缺省"}],"suggestedStages":[{"title":"阶段名","weightPct":数字,"acceptance":"验收标准"}],"liveProtocolPreview":{"title":"协议标题","responsibilities":["双方权责要点"],"acceptanceRules":["验收规则"],"breachNotes":["违约保障要点"]},"smartPromises":["针对本单的贴心约定短句3~4条，可缺省"]}',
    hasSlots
      ? "缺项留空字符串、budget 缺失填 0；不要 markdown；guidedFields 结构已冻结：只准按下方清单的 key 回填 value（question 必须照抄对应 label，禁止改写 options 与 widget，禁止新增任何 key）；类目外的重要补充信息用 key=「specialReq」、question=「特别要求」回填；同一语义只问一条；时长值必须写明单位（如 90分钟、6小时）。suggestedStages：简单单次服务（跑腿/按摩/维修/保洁等一次交付）只给 1 期整单 100%；仅真正复杂多工序/长周期任务（装修/多天陪护等）才给 2~3 期，权重合计 100。"
      : "缺项留空字符串、budget 缺失填 0；不要 markdown；guidedFields 按行业给 2~4 个最关键问题（options 可空数组）。同一语义只问一条：服务项目、服务时长、性别偏好、详细地址、上门时间各最多一条，禁止同义反复；guidedFields 的 key 只能填 2~8 字简明名词短语（如主色调、核心文案、尺寸与场景），优先复用类目标准槽位名，严禁把完整问句（尤其以「请问」开头的整句）当作 key 或标签，同义问法只保留一条、问题用简洁短标签表述（如「尺寸与场景？」）；时长值必须写明单位（如 90分钟、6小时）。suggestedStages：简单单次服务（跑腿/按摩/维修/保洁等一次交付）只给 1 期整单 100%；仅真正复杂多工序/长周期任务（装修/多天陪护等）才给 2~3 期，权重合计 100。",
  ];
  if (hasSlots) {
    lines.push(
      `冻结槽位清单（只准按 key 填 value，不得改名不得新增）：${slots!.map((s) => `${s.key}「${s.label}」[${s.options.length > 0 ? s.options.join("/") : "自由填写"}]`).join("；")}`,
    );
  }
  if (deliveryMode === "online") {
    lines.push("交付方式 deliveryMode=online（纯线上）：liveProtocolPreview.responsibilities 只能围绕在线交付标准、阶段预览、版权归属与修改权益，严禁生成「按时上门」「到达现场」「提供真实门牌地址」等线下措辞；smartPromises 写在线交付避坑短句。");
  } else if (deliveryMode === "buddy") {
    lines.push("交付方式 deliveryMode=buddy（互助搭子）：liveProtocolPreview.responsibilities 写清碰面时间地点与互相配合，smartPromises 写搭子避坑短句。");
  } else if (deliveryMode === "onsite") {
    lines.push("交付方式 deliveryMode=onsite（线下上门）：liveProtocolPreview.responsibilities 写上门/汇合时间、现场配合与验收标准，smartPromises 写上门避坑短句。");
  }
  return lines.join("\n");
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

/**
 * LLM guidedFields 只取 key→value 对（根治第 2 刀）：结构（question/options/widget）一律丢弃，
 * 只保留非空值按确定性 key 回填 Canonical 槽位；无 question 的纯 {key,value} 回填同样可达。
 */
function extractGuidedValuesByKey(raw: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const it = item as Record<string, unknown>;
    const key = typeof it.key === "string" ? it.key.trim().slice(0, 32) : "";
    const rawValue = Array.isArray(it.value)
      ? it.value.filter((v): v is string => typeof v === "string").join("；")
      : it.value;
    // 第2A刀：home_rules 多选拼接放宽至 180 字，避免勾选几个禁忌就被砍掉一半；其余仍 60 字。
    const value = typeof rawValue === "string" ? rawValue.trim().slice(0, key === "home_rules" ? 180 : 60) : "";
    if (key && value) out.set(key, value);
  }
  return out;
}

/**
 * null 长尾硬语法清洗：Canonical 未命中的动态槽位剥除「请问/哪种/是什么」等口语壳，
 * 收敛为 2~8 字短名词 label；选项去空去重并收口到 6 项，选择型槽位选项不足 2 项时降级为文本输入（整洁可点）。
 */
export function cleanLongTailGuidedFields(fields: readonly GuidedField[]): GuidedField[] {
  return fields.map((f) => {
    let label = cleanGuidedLabel(f.question)
      .replace(/^(请问|请您|请)/, "")
      .replace(/(是怎样的|是什么样的|是什么|要什么|怎么样|做什么|吗)+[？?]?$/, "")
      .replace(/^是?(哪种|哪个|什么|做什么)/, "")
      .trim();
    if (!label) label = f.key;
    label = label.slice(0, 8);
    const options = [...new Set(f.options.map((o) => o.trim()).filter(Boolean))].slice(0, 6);
    const needsOptions = f.widget === "chips" || f.widget === "toggle" || f.widget === "time_slot";
    const keyLooksBad = /[？?]|请问/.test(f.key) || f.key.length > 16;
    return {
      ...f,
      key: keyLooksBad ? label : f.key,
      question: label,
      options,
      ...(needsOptions && options.length < 2 ? { widget: "text" as const } : {}),
    };
  });
}

/** smartPromises 围栏：只收 2~40 字短句，去重上限 4 条（LLM 自由文本不得直达 UI）。 */
export function sanitizeSmartPromises(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const t = item.trim().replace(/^[·•\-\s]+/, "").slice(0, 40);
    if (t.length >= 2 && !out.includes(t)) out.push(t);
    if (out.length >= 4) break;
  }
  return out;
}

/** smartPromises 确定性兜底：LLM 未返回/离线/mock 时按类目与交付方式给出贴心短句，恒非空。 */
export function fallbackSmartPromises(category: string, deliveryMode: DeliveryMode): string[] {
  const c = category || "";
  if (/设计|海报|Logo|视觉|品牌|平面/.test(c)) {
    return ["交付可编辑源文件，方便后续改字换图", "先看一版预览，确认方向后再定终稿", "重要文案请提前确认，减少反复改版"];
  }
  if (/宠物|寄养|猫咪|狗狗/.test(c)) {
    return ["每天发一张宠物状态照片，喂食和遛弯都打卡", "离家前把口粮和注意事项写清，照护不添乱", "接送时间提前约好，避免宠物空等"];
  }
  if (/陪诊|陪护|看护|医院|康复|养老|长辈/.test(c)) {
    return ["协助取药并记录医嘱，离院前再核对一遍", "行动不便时提前安排轮椅和陪同路线", "检查单据当面点清，避免遗漏"];
  }
  if (deliveryMode === "online") {
    return ["先在线上看阶段预览，确认后再进入下一步", "交付内容留存平台记录，验收有据可查", "修改范围提前说清，避免来回返工"];
  }
  if (deliveryMode === "buddy") {
    return ["碰面前先确认时间地点，迟到先打电话说明", "AA 或分工提前说清，现场不尴尬", "结束后互相确认一句再各回各家"];
  }
  return ["约定时间提前一点到达，迟到先打电话说明", "开始前把要做的事再核对一遍", "完成后当面确认结果再结束"];
}

const ONLINE_RESPONSIBILITY_TEMPLATES = [
  "按约定时间在线交付成果并保留交付记录",
  "通过平台在线预览并确认验收，验收凭证留存可查",
  "交付物版权与修改权益按双方确认范围执行",
];
const OFFLINE_PHRASE_RE = /上门|到达现场|到院|施工现场|真实地址|门牌|服务地点|按时到达/;

/** 纯线上交付文案洗涤：剔除线下措辞并注入干净在线条款（模板兜底，不靠脆弱字符串替换擦屁股）。 */
export function sanitizePreviewForDeliveryMode(
  preview: LiveProtocolPreview,
  deliveryMode: DeliveryMode,
  category = "",
): LiveProtocolPreview {
  if (deliveryMode !== "online") return preview;
  const kept = preview.responsibilities.map((t) => t.trim()).filter((t) => t && !OFFLINE_PHRASE_RE.test(t));
  const hasOnlineClause = kept.some((t) => /在线|交付|预览|源文件|验收/.test(t));
  const templates = /设计|海报|Logo|视觉|品牌|平面/.test(category)
    ? ["交付可编辑源文件并保留在线预览记录", ...ONLINE_RESPONSIBILITY_TEMPLATES.slice(1)]
    : ONLINE_RESPONSIBILITY_TEMPLATES;
  const responsibilities = [...kept];
  if (!hasOnlineClause) responsibilities.unshift(templates[0]);
  for (const t of templates) {
    if (responsibilities.length < 3 && !responsibilities.includes(t)) responsibilities.push(t);
  }
  return {
    ...preview,
    responsibilities: responsibilities.slice(0, 4),
    acceptanceRules: preview.acceptanceRules.map((s) => s.replace(/完工现场对比照片|现场对比照片/g, "在线成果预览确认")),
  };
}

export interface InterpretAssembly {
  draft: TalkDraft;
  missing: DraftField[];
  question: string | null;
  source: "llm" | "rules";
  /** 8A：switch_demand 时旧上下文已整单重置，前端据此清手改锁/微件/建议并承接气泡。 */
  intentAction: "continue" | "switch_demand";
  previousCategory: string | null;
  /** 5A 升维输出（行业画像/引导问题/推荐阶段/实时预览；LLM 优先，规则兜底恒有）。 */
  domainProfile: DomainProfile;
  guidedFields: GuidedField[];
  suggestedStages: SuggestedStage[];
  liveProtocolPreview: LiveProtocolPreview;
  /** AI 动态贴心约定建议（LLM 附带或确定性兜底，恒非空）。 */
  smartPromises: string[];
}

/**
 * 纯装配：prev + 本轮补丁 + 照片事实 → 结果（含追问与 5A 升维输出）。
 * extrasRaw 为 LLM 原始 JSON 对象（可缺省）；任何非法字段由 publish-draft 围栏丢弃回落行业规则。
 */
export interface IntentSwitchInfo {
  previousCategory: string;
  newCategoryLabel?: string;
  rawText: string;
}

export function assembleInterpret(
  prev: TalkDraft,
  patch: TalkDraft | null,
  photoFacts: string[],
  extrasRaw?: unknown,
  guidedStatus?: GuidedField[] | null,
  lastAskedText?: string | null,
  switchInfo?: IntentSwitchInfo | null,
  opts?: { deliveryMode?: DeliveryMode; onlineOnly?: boolean },
): InterpretAssembly {
  const isSwitch = !!switchInfo;
  // 8A switch_demand：彻底重置旧类目上下文——从空草案起步，补丁先经品类串扰清洗，
  // 客户端旧已确认值（guidedStatus）与 LLM 旧分期/预览一律作废，按新品类指南重建。
  const base = isSwitch ? emptyDraft() : prev;
  const cleanPatch = isSwitch
    ? scrubPatchForSwitch(patch ?? emptyDraft(), {
        switch: true,
        newCategoryLabel: switchInfo.newCategoryLabel,
        previousCategory: switchInfo.previousCategory,
      }, switchInfo.rawText)
    : (patch ?? emptyDraft());
  const draft = mergeDraft(base, cleanPatch, photoFacts);
  const canonicalForMode = resolveCanonicalCategory(draft.category);
  const deliveryMode: DeliveryMode =
    opts?.deliveryMode ?? (opts?.onlineOnly ? "online" : canonicalForMode?.onlineOnly ? "online" : "onsite");
  const missing = missingOf(draft, { onlineOnly: deliveryMode === "online", deliveryMode });
  const corpus = `${draft.category} ${draft.note} ${draft.area}`;
  const guide = resolveIndustryGuide(corpus);
  const extras = (extrasRaw && typeof extrasRaw === "object" ? extrasRaw : {}) as Record<string, unknown>;
  const domainProfile = isSwitch
    ? buildDomainProfile(draft, guide)
    : (normalizeDomainProfile(extras.domainProfile) ?? buildDomainProfile(draft, guide));
  // 8A 单一数据源：客户端已确认值按 key 优先保留（LLM 每轮整表重写也不得覆盖），
  // 空缺值再用语料子串规则兜底抽取——芯片答案不再靠 LLM 自觉回填。
  const clientConfirmed = new Map(
    isSwitch ? [] : (guidedStatus ?? []).filter((g) => g.value).map((g) => [g.key, g.value] as const),
  );
  // 根治第 2 刀控制权翻转：Canonical Schema 投影为唯一结构基底，LLM 只按确定性 key 回填值
  // （自编 question/options/widget 一律丢弃）；未知键非空值归并进 specialReq；类目未命中
  // （resolveCanonicalCategory 回 null）时完整沿用原 LLM 整表/行业指南链，五级降级不卡死。
  const canonical = canonicalForMode;
  let guidedBase: GuidedField[];
  let unknownSupplement = "";
  if (canonical) {
    const schemaKeys = new Set((getCategorySchema(canonical.id)?.slots ?? []).map((s) => s.key));
    const llmValues = extractGuidedValuesByKey(extras.guidedFields);
    const values: Record<string, string> = {};
    for (const k of schemaKeys) {
      let v = clientConfirmed.get(k) || llmValues.get(k) || "";
      if (!v && k === "duration") v = clientConfirmed.get("companionTime") || llmValues.get("companionTime") || "";
      if (v) values[k] = v;
    }
    const parts: string[] = [];
    for (const [k, v] of llmValues) {
      if (schemaKeys.has(k) || k === "specialReq" || k === "companionTime") continue;
      parts.push(`${k}：${v}`);
    }
    const specVal = llmValues.get("specialReq");
    if (specVal) parts.push(specVal);
    unknownSupplement = parts.join("；");
    guidedBase = projectCategoryToGuidedFields(canonical.id, values);
  } else {
    const llmLongTail = normalizeGuidedFields(extras.guidedFields);
    guidedBase = isSwitch
      ? buildGuidedFields(draft, guide)
      : (llmLongTail ? cleanLongTailGuidedFields(llmLongTail) : buildGuidedFields(draft, guide));
  }
  const fullCorpus = `${draft.category} ${draft.note} ${draft.area} ${draft.time}`;
  const mergedGuided = guidedBase.map((g) => {
    const confirmed = clientConfirmed.get(g.key);
    if (confirmed) return { ...g, value: confirmed };
    if (!g.value) {
      const extracted = extractGuidedValue(g.options, fullCorpus);
      if (extracted) return { ...g, value: extracted };
    }
    return g;
  });
  // 9 批跨轮保留：上一轮引导项（无论已答未答）若在本轮列表中 key 与文案都对不上，
  // 追加保留原样——未答项不蒸发，已答项不因 LLM 换题而孤儿化（switch_demand 时整体作废）。
  const retained = isSwitch
    ? []
    : (guidedStatus ?? []).filter(
        (g) =>
          !(canonical && g.key === "companionTime") &&
          !mergedGuided.some((x) => x.key === g.key || x.question === g.question),
      );
  // 11 批语义槽位归一：同槽位（项目/时长/性别偏好/地址/时间）永远只保留一条，新值更新旧值。
  const guided0 = dedupeGuidedFields(
    [...mergedGuided, ...retained].map((g) => (typeof g.step === "number" ? g : { ...g, step: inferGuidedStep(g) })),
  ).slice(0, 8);
  // 未知键补充统一落 specialReq（复用现行收尾槽，不新造字段；已有槽位则追加不覆盖）
  if (unknownSupplement) {
    const spec = guided0.find((g) => g.key === "specialReq");
    if (spec) spec.value = spec.value ? `${spec.value}；${unknownSupplement}` : unknownSupplement;
    else guided0.push({ key: "specialReq", question: "特别要求", options: [], required: false, value: unknownSupplement, step: 5 });
  }
  // 11 批时长一致性：duration 槽位定值后，清理备注里冲突的旧时长文本（如残留 60 分钟）。
  {
    const durField = guided0.find((g) => semanticSlotOf(g) === "duration" && g.value);
    const mins = durField ? parseDurationMinutes(durField.value) : null;
    if (mins !== null) draft.note = scrubStaleDurationFromNote(draft.note, mins);
  }
  // 9 批复杂度门禁：原生单期指南（跑腿/按摩/维修/保洁/通用）强制单期收口（大模型不得擅自拆期）；
  // 原生多期指南（看护/装修）或文本命中复杂信号才允许 LLM 分期，LLM 若只给单期则回 GUIDE 多期默认。
  const llmStages = normalizeSuggestedStages(extras.suggestedStages);
  const allowMulti = guide.stages.length > 1 || hasComplexitySignals(`${corpus} ${patch?.note ?? ""}`);
  const stages0 = isSwitch
    ? guide.stages.map((s) => ({ ...s }))
    : !allowMulti
      ? guide.stages.map((s) => ({ ...s }))
      : llmStages && llmStages.length > 1
        ? llmStages
        : guide.stages.map((s) => ({ ...s }));
  const preview0 = isSwitch
    ? buildLiveProtocolPreview(draft, guide, stages0)
    : (normalizeLiveProtocolPreview(extras.liveProtocolPreview) ??
      buildLiveProtocolPreview(draft, guide, stages0));
  const deliveryPreview = sanitizePreviewForDeliveryMode(preview0, deliveryMode, draft.category);
  // 11 批隐私红线：身体隐私品类（上门按摩等）强制禁用完工对比照片——洗掉验收/预览里的对比照表述，
  // 且不走拍照联动追加（防私密服务被诱导拍摄现场）。
  const scrubPrivacyPhoto = (s: string) =>
    s.replace(/完工现场对比照片|现场对比照片|对比照片/g, "时间打卡凭证");
  const privacyStages = guide.privacySensitive
    ? stages0.map((s) => ({ ...s, acceptance: scrubPrivacyPhoto(s.acceptance) }))
    : stages0;
  const privacyPreview = guide.privacySensitive
    ? {
        ...deliveryPreview,
        responsibilities: deliveryPreview.responsibilities.map(scrubPrivacyPhoto),
        acceptanceRules: deliveryPreview.acceptanceRules.map(scrubPrivacyPhoto),
      }
    : deliveryPreview;
  // 6 批拍照联动：有照片事实时，现场特征进引导项、对比照要求进每期验收与预览规则（规则/LLM 两路皆生效）。
  const { guidedFields, suggestedStages, liveProtocolPreview } = guide.privacySensitive
    ? { guidedFields: guided0, suggestedStages: privacyStages, liveProtocolPreview: privacyPreview }
    : applyPhotoEvidence({
        guidedFields: guided0,
        suggestedStages: stages0,
        liveProtocolPreview: deliveryPreview,
        photoFacts,
      });
  const smartRaw = sanitizeSmartPromises(extras.smartPromises);
  const smartPromises = smartRaw.length > 0 ? smartRaw : fallbackSmartPromises(draft.category, deliveryMode);
  return {
    draft,
    missing,
    question: nextQuestion(missing, guidedFields, lastAskedText, guide),
    source: patch ? "llm" : "rules",
    intentAction: isSwitch ? "switch_demand" : "continue",
    previousCategory: isSwitch ? switchInfo.previousCategory : null,
    domainProfile,
    guidedFields,
    suggestedStages,
    liveProtocolPreview,
    smartPromises,
  };
}
