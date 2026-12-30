/**
 * 会话发单草稿（TalkPublish R2a）。
 *
 * 六圈定位：增长圈（发单转化）× 体验圈（会话形态）；不碰交易圈与治理语义。
 * 宪法对照：#10 失败降级（interpret 不可用时 nextQuestion 规则追问永不裸奔）；
 * 红线零品类硬编码（category 自由文本，归一化复用 resolveAmmoIdForPublish）。
 *
 * Pure + unit-testable; 唯一依赖同为纯函数的 slot-normalize（追问文本归一）。
 */
import { cleanGuidedLabel, guidedSlotHint } from "../contracts/slot-normalize"; export { cleanGuidedLabel, formatGuidedAnswer, guidedSlotHint, guidedSlotKey, sameGuidedLabel } from "../contracts/slot-normalize"; import { canonicalSemanticSlotOf } from "./canonical-categories";
/** 会话拼出的发单草稿（与 WaveBasics 对齐的子集 + 预算/备注）。 */
export interface TalkDraft {
  category: string;
  time: string;
  area: string;
  /** >0 有效；0/NaN = 缺失。 */
  budgetYuan: number;
  note: string; onlineOnly?: boolean; deliveryMode?: "online" | "onsite" | "buddy";
}

export type DraftField = "category" | "time" | "area" | "budget";

/** LLM 解释一轮的结果（含规则兜底形态）。 */
export interface InterpretResult {
  draft: TalkDraft;
  missing: DraftField[];
  /** 缺项时的追问（一句）；无缺项回 null。 */
  question: string | null;
  /** 照片转写出的文本事实（并入 note 之前）。 */
  photoFacts: string[];
  source: "llm" | "rules";
  /* 5A 升维输出（向后兼容：旧客户端忽略即可；photoFacts 本轮必填见上） */
  /** 8A 意图动作：切换需求品类时为 switch_demand（前端据此清空旧上下文并承接气泡）。 */
  intentAction?: "continue" | "switch_demand";
  /** 切换时上一单类目原文（承接文案用）。 */
  previousCategory?: string | null;
  domainProfile?: DomainProfile | null;
  guidedFields?: GuidedField[];
  suggestedStages?: SuggestedStage[];
  liveProtocolPreview?: LiveProtocolPreview | null; smartPromises?: string[];
}

/** 5A 行业场景画像：识别出的场景名 + 风控/协议侧重点标签。 */
export interface DomainProfile {
  scene: string;
  focusTags: string[];
}

/** 5A 动态引导问题项（语音/文字/芯片三路皆可答，增量合并）。 */
export interface GuidedField {
  key: string;
  question: string;
  options: string[];
  required: boolean;
  value: string;
  /** 6 批声明式微件类型（白名单外一律回落 chips/text，绝不按未校验类型渲染）。 */
  widget?: GuidedWidgetKind;
  /** 10 批引导节奏步序（1 定性 / 2 核心约束 / 3 时间地点 / 4 预算 / 5 附加收尾）。 */
  step?: number;
}

/** 6 批 GenUI 声明式微件白名单：前端只映射预注册组件，防注入。 */
export type GuidedWidgetKind =
  | "chips"
  | "toggle"
  | "number_step"
  | "stage_ratio"
  | "time_slot"
  | "text";

export const GUIDED_WIDGET_KINDS: readonly GuidedWidgetKind[] = [
  "chips",
  "toggle",
  "number_step",
  "stage_ratio",
  "time_slot",
  "text",
];

/** 白名单归一：非法/缺省回 undefined（由 resolveGuidedWidget 按选项推导）。 */
export function normalizeGuidedWidget(raw: unknown): GuidedWidgetKind | undefined {
  return typeof raw === "string" &&
    (GUIDED_WIDGET_KINDS as readonly string[]).includes(raw)
    ? (raw as GuidedWidgetKind)
    : undefined;
}

/** 渲染侧最终类型：声明优先，缺省有选项→chips、无选项→text。
 *  8C：声明 chips/time_slot 但 options 为空时强制回落 text 真输入框——
 *  绝不渲染「只有标题的空白卡」（LLM 声明 chips 却不给选项是实测故障形态）。 */
export function resolveGuidedWidget(field: Pick<GuidedField, "widget" | "options">): GuidedWidgetKind {
  if (field.widget && (GUIDED_WIDGET_KINDS as readonly string[]).includes(field.widget)) {
    if ((field.widget === "chips" || field.widget === "time_slot") && !(field.options && field.options.length > 0)) {
      return "text";
    }
    return field.widget;
  }
  return field.options && field.options.length > 0 ? "chips" : "text";
}

/** 照片识别引导项的固定键（发单桥据此把现场事实带入 bizParams.domainFocus）。 */
export const SITE_FACTS_KEY = "siteFacts";
/** 完工对比照片验收语（同步写进每期验收标准与预览的验收规则）。 */
export const COMPLETION_PHOTO_ACCEPTANCE = "完工须提供现场对比照片（与发单时现场图对照）";

/** 5A 行业推荐验收阶段（weightPct 合计应为 100）。 */
export interface SuggestedStage {
  title: string;
  weightPct: number;
  acceptance: string;
}

/** 5A 实时生长的《智能协议》草案预览摘要。 */
export interface LiveProtocolPreview {
  title: string;
  responsibilities: string[];
  acceptanceRules: string[];
  breachNotes: string[];
}

const MAX_TEXT = 120;

function cleanText(v: unknown): string {
  return typeof v === "string" ? v.trim().slice(0, MAX_TEXT) : "";
}

function cleanBudget(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.floor(n), 9999999);
}

export function emptyDraft(): TalkDraft {
  return { category: "", time: "", area: "", budgetYuan: 0, note: "" };
}

/** 毒丸围栏：LLM/客户端任何形状输入 → 合法草稿（非法字段丢弃取严）。 */
export function normalizeDraft(raw: unknown): TalkDraft {
  if (!raw || typeof raw !== "object") return emptyDraft();
  const r = raw as Record<string, unknown>;
  return {
    category: cleanText(r.category),
    time: cleanText(r.time),
    area: cleanText(r.area),
    budgetYuan: cleanBudget(r.budgetYuan ?? r.budget),
    note: cleanText(r.note),
  };
}

/** 合并两轮草稿：新值非空才覆盖（照片事实追加进 note）。 */
export function mergeDraft(prev: TalkDraft, patch: TalkDraft, photoFacts: string[] = []): TalkDraft {
  const facts = photoFacts.map((f) => f.trim()).filter(Boolean).map((f) => f.slice(0, 60));
  const note = [prev.note, patch.note, ...facts].map((s) => s.trim()).filter(Boolean).join("；").slice(0, 300);
  return {
    category: patch.category || prev.category,
    time: patch.time || prev.time,
    area: patch.area || prev.area,
    budgetYuan: patch.budgetYuan > 0 ? patch.budgetYuan : prev.budgetYuan,
    note,
  };
}

export function missingOf(d: TalkDraft, opts?: { onlineOnly?: boolean; deliveryMode?: "online" | "onsite" | "buddy" }): DraftField[] {
  const m: DraftField[] = [];
  if (!d.category) m.push("category");
  if (!d.time) m.push("time");
  if (!d.area && !opts?.onlineOnly && opts?.deliveryMode !== "online" && !d.onlineOnly && d.deliveryMode !== "online") m.push("area");
  if (d.budgetYuan <= 0) m.push("budget");
  return m;
}

const FIELD_QUESTION: Record<DraftField, string> = {
  category: "这是哪类服务？比如：上门做饭、空调维修",
  time: "希望什么时候上门？比如：明天上午 10 点",
  area: "服务地址在哪里？比如：幸福家园小区",
  budget: "预算大概多少？比如：100",
};

/** 统一待办追问项（8A→10 批五步节奏）：步序 1 定性 / 2 核心约束 / 3 时间地点 / 4 预算 / 5 附加收尾。 */
export interface QuestionItem {
  key: string;
  text: string;
  kind: "main" | "guided";
  step: number;
}

/** 行业语境化时间/地点问法（step3 禁千篇一律模板）：按指南 key 给贴合行业的自然问法。 */
export const FIELD_QUESTION_BY_GUIDE: Record<string, { time: string; area: string }> = {
  errand: { time: "希望多久内送到？比如：1小时内、今天内", area: "从哪里取件、送到哪里？" },
  care: { time: "大概从哪天开始、陪护几天？", area: "去哪家医院或哪个小区？" },
  renovation: { time: "希望什么时候开工？工期几天比较合适？", area: "施工地址在哪里（哪个小区）？" },
  massage: { time: "希望什么时候上门？", area: "请提供详细地址（小区/门牌号）" },
  appliance: { time: "希望什么时候上门检修？", area: "设备在哪个地址？" },
  housekeeping: { time: "希望什么时候来保洁？", area: "服务地址在哪里？" },
};

/** 引导项步序推断（LLM 项缺 step 时按 key/问法关键词归步）。 */
export function inferGuidedStep(field: Pick<GuidedField, "key" | "question">): number {
  const k = field.key.toLowerCase();
  const q = field.question;
  if (k === "specialreq" || /特别要求|注意事项|还有没有/.test(q)) return 5;
  if (/pickup|delivery|hospital|address|companiontime|deadline|地点|地址|医院|小区|时间|时段|哪天|几时/.test(k) || /从哪里|送到哪里|哪家医院|哪个小区|详细地址|施工地址|服务地址|从哪天|陪护几天|多久送到|什么时候开工/.test(q)) return 3;
  if (/patient|contraindication|iteminfo|contact|materials|highrisk|workarea|fault|preference|therapist/.test(k)) return 2;
  if (/type|scope|category|项目|时长|类型|照护|陪护|康复/.test(k)) return 1;
  return 2;
}

export function guidedStepOf(g: GuidedField): number {
  return typeof g.step === "number" && g.step >= 1 && g.step <= 5 ? g.step : inferGuidedStep(g);
}

/* ============ 11 批语义槽位归一 + 时长规范化（同槽位永只一条，杜绝三行重复） ============ */

/** 把不同问法的同类引导项归一到标准语义槽位（key/问法/选项三路判定）。 */
export function semanticSlotOf(field: Pick<GuidedField, "key" | "question" | "options">): string {
  const canonSlot = canonicalSemanticSlotOf(field.key); if (canonSlot) return canonSlot; const k = field.key.toLowerCase();
  const q = field.question;
  const opts = (field.options ?? []).join("、");
  if (/gender|sex|性别/.test(k) || /性别|男技师|女技师|男女师傅/.test(q) || /(男|女)性[^、]{0,6}优先/.test(opts)) return "gender_pref";
  if (/pickup/.test(k)) return "address_pickup";
  if (/delivery/.test(k)) return "address_delivery";
  if (/^(duration|serviceduration|length|时长)$/.test(k) || /duration|时长|需要多久|做多久|服务时长|预计时长/.test(k) || /服务时长|预计时长/.test(q)) return "duration";
  if (/schedule|companiontime|deadline|appointment|visittime/.test(k) || /什么时候|上门时间|开始时间|预约时间|服务时间|哪天开始|陪护几天|需要陪同的时段/.test(q)) return "schedule_time";
  if (/address|hospital|location|^area$/.test(k) || /详细地址|服务地点|去哪家医院|哪个小区|地址在哪里|施工地址|服务地址/.test(q)) return "address";
  if (/service(item|type|project)?|project|servicename|^type$|scope|caretype/.test(k) || /想做哪个项目|具体.{0,4}项目|服务项目|保洁范围|哪类服务|日常照护.*病人陪护/.test(q)) return "service_item";
  const hint = guidedSlotHint(field); if (hint) return hint.slot; return `label:${cleanGuidedLabel(q) || k.replace(/[^a-z0-9]/g, "")}`;
}

/** 时长解析：'360'（纯数字≥20 记分钟、<20 记小时）/'360分钟'/'6小时'/'90 min'/'半天'/'一天' → 分钟数。 */
export function parseDurationMinutes(text: string | null | undefined): number | null {
  const t = String(text ?? "").trim();
  if (!t) return null;
  if (/^半天$/.test(t)) return 240;
  if (/^(一天|全天)$/.test(t)) return 480;
  const bare = t.match(/^(\d+(?:\.\d+)?)$/);
  if (bare) {
    const n = Number(bare[1]);
    return n >= 20 ? Math.round(n) : Math.round(n * 60);
  }
  const hour = t.match(/(\d+(?:\.\d+)?)\s*(小时|hours?|h)(?![a-zA-Z])/i);
  if (hour) return Math.round(Number(hour[1]) * 60);
  const min = t.match(/(\d+(?:\.\d+)?)\s*(分钟|minutes?|mins?|min)(?![a-zA-Z])/i);
  if (min) return Math.round(Number(min[1]));
  if (/半天/.test(t)) return 240;
  if (/(一天|全天)/.test(t)) return 480;
  return null;
}

/** 从一组文本里取时长（取最大值：自定义新时长优先于残留旧文本如 60 分钟）。 */
export function extractDurationMinutes(texts: Array<string | null | undefined>): number | null {
  let best: number | null = null;
  for (const t of texts) {
    const s = String(t ?? "");
    const hour = s.match(/(\d+(?:\.\d+)?)\s*(小时|hours?|h)(?![a-zA-Z])/i);
    const min = s.match(/(\d+(?:\.\d+)?)\s*(分钟|minutes?|mins?|min)(?![a-zA-Z])/i);
    const cands: number[] = [];
    if (hour) cands.push(Math.round(Number(hour[1]) * 60));
    if (min) cands.push(Math.round(Number(min[1])));
    for (const c of cands) if (best === null || c > best) best = c;
  }
  return best;
}

/** 时长规范展示：360 → '360 分钟（6 小时）'。 */
export function formatDurationMinutes(totalMinutes: number): string {
  const m = Math.round(totalMinutes);
  if (m >= 120 && m % 60 === 0) return `${m} 分钟（${m / 60} 小时）`;
  if (m >= 60) {
    const h = Math.round((m / 60) * 10) / 10;
    return `${m} 分钟（${Number.isInteger(h) ? h : h.toFixed(1)} 小时）`;
  }
  return `${m} 分钟`;
}

/** 清理备注里与现行时长冲突的旧时长文本（统一替换为规范时长）。 */
export function scrubStaleDurationFromNote(note: string, minutes: number | null): string {
  if (minutes === null || !note) return note;
  const canon = formatDurationMinutes(minutes);
  return note
    .replace(/\d+(?:\.\d+)?\s*(小时|分钟|minutes?|mins?|min|hours?|h)(?![a-zA-Z])/gi, canon)
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * 引导项语义去重：同槽位永远只保留一条（新值更新旧值、选项取并集、必填取或、步序取最小）。
 * 代表项取组内首项（保指南/本地口径），值取组内最后一个非空；duration 槽位值自动规范单位。
 * 问法完全相同的项也视为同组（防 LLM 换 key 复读）。
 */
export function dedupeGuidedFields(fields: GuidedField[]): GuidedField[] {
  const groups: Array<{ slot: string; questionNorm: string; rep: GuidedField }> = [];
  const normQ = (s: string) => cleanGuidedLabel(s).replace(/\s/g, "");
  for (const f of fields) {
    const slot = semanticSlotOf(f);
    const qn = normQ(f.question);
    let g = groups.find((x) => x.slot === slot || x.questionNorm === qn);
    if (!g) {
      g = { slot, questionNorm: qn, rep: { ...f, options: [...(f.options ?? [])] } };
      groups.push(g);
      continue;
    }
    const rep = g.rep;
    if (f.value) rep.value = f.value;
    rep.required = rep.required || f.required;
    const opts = new Set(rep.options);
    for (const o of f.options ?? []) opts.add(o);
    rep.options = [...opts].slice(0, 8);
    if (!rep.widget && f.widget) rep.widget = f.widget;
    const rs = typeof rep.step === "number" ? rep.step : null;
    const fs = typeof f.step === "number" ? f.step : null;
    if (rs === null || (fs !== null && fs < rs)) {
      if (fs !== null) rep.step = fs;
    }
  }
  return groups.map((g) => {
    if (g.slot === "duration" && g.rep.value) {
      const mins = parseDurationMinutes(g.rep.value) ?? extractDurationMinutes([g.rep.value]);
      if (mins !== null) g.rep = { ...g.rep, value: formatDurationMinutes(mins) };
    }
    return g.rep;
  });
}

/**
 * 待办队列构建（10 批五步节奏）：类目(step1) → 定性引导(1) → 核心约束(2) → 时间地点(3) → 预算(4) → 附加收尾(5)。
 * step3 先行业引导项（取送双址/医院等具体问法）、再主字段时间/地点（指南语境化问法）；
 * step5 收尾项（含非必填）排最后，已答（含已跳过「不需要」）自动出队。
 */
export function buildQuestionQueue(
  missing: DraftField[],
  guided: GuidedField[] = [],
  guide?: { key: string } | null,
): QuestionItem[] {
  const items: QuestionItem[] = [];
  const phrases = (guide && FIELD_QUESTION_BY_GUIDE[guide.key]) || null;
  const unfilled = guided.filter((g) => !g.value);
  const byStep = (s: number, requiredOnly: boolean) =>
    unfilled.filter((g) => guidedStepOf(g) === s && (!requiredOnly || g.required));
  if (missing.includes("category")) {
    items.push({ key: "main:category", text: FIELD_QUESTION.category, kind: "main", step: 1 });
  }
  for (const g of byStep(1, true)) items.push({ key: `guided:${g.key}`, text: g.question, kind: "guided", step: 1 });
  for (const g of byStep(2, true)) items.push({ key: `guided:${g.key}`, text: g.question, kind: "guided", step: 2 });
  for (const g of byStep(3, true)) items.push({ key: `guided:${g.key}`, text: g.question, kind: "guided", step: 3 });
  if (missing.includes("time")) {
    items.push({ key: "main:time", text: phrases?.time ?? FIELD_QUESTION.time, kind: "main", step: 3 });
  }
  if (missing.includes("area")) {
    items.push({ key: "main:area", text: phrases?.area ?? FIELD_QUESTION.area, kind: "main", step: 3 });
  }
  if (missing.includes("budget")) {
    items.push({ key: "main:budget", text: FIELD_QUESTION.budget, kind: "main", step: 4 });
  }
  for (const g of byStep(5, false)) items.push({ key: `guided:${g.key}`, text: g.question, kind: "guided", step: 5 });
  return items;
}

/**
 * 规则追问（#10 兜底）：队列首项，但**绝不连续两轮输出同一字符串**——
 * 若队首文本与上一轮已问文本相同且队列里还有其他项，轮换到下一项。
 * （队列仅剩一项时无可轮换，重复不可避免，此时原样返回。）
 */
export function nextQuestion(
  missing: DraftField[],
  guided: GuidedField[] = [],
  lastAskedText?: string | null,
  guide?: { key: string } | null,
): string | null {
  const queue = buildQuestionQueue(missing, guided, guide);
  if (queue.length === 0) return null;
  if (lastAskedText && queue.length > 1) {
    const rotated = queue.find((q) => q.text !== lastAskedText);
    if (rotated) return rotated.text;
  }
  return queue[0].text;
}

/** 照片事实条数上限（防 note 膨胀）。 */
export const MAX_PHOTO_FACTS = 3;

/* ============ 5A 行业深度引导（规则层；LLM 可覆盖文案，规则永不缺席） ============ */

export interface IndustryGuide {
  key: string;
  scene: string;
  patterns: RegExp[];
  focusTags: string[];
  guided: Array<{
    key: string;
    question: string;
    options: string[];
    required: boolean;
    widget?: GuidedWidgetKind;
    step?: number;
  }>;
  stages: SuggestedStage[];
  responsibilities: string[];
  breachNotes: string[];
  /** 11 批隐私敏感品类（身体隐私服务）：强制禁用完工对比照片，改时间打卡/完成确认核销。 */
  privacySensitive?: boolean;
}

const INDUSTRY_GUIDES: IndustryGuide[] = [
  {
    key: "errand",
    scene: "同城跑腿",
    patterns: [/跑腿/, /代[买购]/, /取送/, /帮取/, /同城配送/, /送文件/, /送花/],
    focusTags: ["取送双址核销", "物品贵重与易碎申报", "超时赔付约定", "交接拍照凭证"],
    guided: [
      { key: "pickupAddress", question: "从哪里取件？", options: [], required: true, step: 3 },
      { key: "deliveryAddress", question: "送到哪里？", options: [], required: true, step: 3 },
      { key: "itemInfo", question: "是什么物品？贵重或易碎吗？", options: ["普通物品", "一般贵重", "易碎品"], required: true, widget: "chips", step: 2 },
      { key: "contactMethod", question: "取件联系谁、怎么交接？", options: ["当面交接", "放驿站/前台", "电话联系我"], required: true, widget: "chips", step: 2 },
      { key: "deadline", question: "希望多久送到？", options: ["1小时内", "半天内", "当天内"], required: false, widget: "time_slot", step: 3 },
    ],
    stages: [{ title: "取送交接", weightPct: 100, acceptance: "取件与送达双端核销拍照确认" }],
    responsibilities: ["跑腿员按约定时间取件并送达，交接时双端拍照核销", "贵重或易碎物品须提前申报，破损按申报约定处理"],
    breachNotes: ["超时未送达按约定赔付", "物品丢失或损毁按申报价值与平台规则处理"],
  },
  {
    key: "care",
    scene: "看护陪诊",
    patterns: [/陪诊/, /护工/, /看护/, /照护/, /陪护/, /陪老人/],
    focusTags: ["到院离院打卡", "紧急联系人与安全边界", "资质经验与性别偏好", "全程留痕"],
    guided: [
      { key: "careType", question: "是日常照护、病人陪护还是术后康复？", options: ["日常照护", "病人陪护", "术后康复护理"], required: true, widget: "chips", step: 1 },
      { key: "patientInfo", question: "被照护人是什么情况？", options: [], required: true, step: 2 },
      { key: "hospital", question: "去哪家医院或哪个地址？", options: [], required: true, step: 3 },
      { key: "companionTime", question: "需要陪同的时段？", options: ["半天", "一天", "连续几天"], required: true, widget: "time_slot", step: 3 },
      { key: "preference", question: "对护工有什么偏好？", options: ["不限性别", "同性别优先", "有经验优先"], required: false, widget: "chips", step: 2 },
    ],
    stages: [
      { title: "到院打卡陪诊", weightPct: 40, acceptance: "到院定位打卡 + 陪诊过程记录确认" },
      { title: "结束交接", weightPct: 60, acceptance: "服务结束交接确认 + 家属评价" },
    ],
    responsibilities: ["护工按约定到院陪诊并实时打卡，紧急情况第一时间联系紧急联系人", "照护过程遵守人身安全边界，不越界接触贵重物品与隐私信息"],
    breachNotes: ["无故迟到或爽约按规则赔付并计入信用", "涉及人身安全的争议以打卡与录音证据为准"],
  },
  {
    key: "renovation",
    scene: "装修维修",
    patterns: [/装修/, /施工/, /水电改/, /刷墙/, /吊顶/, /铺砖/, /木工/, /电工/],
    focusTags: ["包工包料确认", "隐蔽工程验收", "闭水试验", "质保尾款", "高空高压资质"],
    guided: [
      { key: "workArea", question: "施工部位和面积大概多大？", options: [], required: true, step: 2 },
      { key: "materials", question: "包工包料还是只做人工？", options: ["包工包料", "自带材料只人工", "现场商量"], required: true, widget: "chips", step: 2 },
      { key: "highRiskWork", question: "是否涉及高压电工或高空作业？", options: ["不涉及", "涉及高压电工", "涉及高空作业"], required: true, widget: "chips", step: 2 },
      { key: "warranty", question: "期望工期和质保怎么约？", options: ["一周内完工", "质保1年", "质保2年以上"], required: false, widget: "time_slot", step: 5 },
    ],
    stages: [
      { title: "开工与隐蔽工程验收", weightPct: 40, acceptance: "隐蔽工程/水电完工拍照验收通过" },
      { title: "完工验收", weightPct: 40, acceptance: "闭水试验通过 + 整体完工确认" },
      { title: "质保尾款", weightPct: 20, acceptance: "质保期满无质量问题后支付尾款" },
    ],
    responsibilities: ["按约定范围与工艺施工，隐蔽工程封板前须验收确认", "包工包料范围内的材料质量由施工方负责并留存凭证"],
    breachNotes: ["工期延误按约定赔付，未验收部分不得要求放款", "质保期内质量问题免费返修，尾款质保期满后支付"],
  },
  {
    key: "massage",
    scene: "上门按摩",
    patterns: [/按摩/, /推拿/, /理疗/, /肩颈/],
    focusTags: ["服务时长与项目", "身体禁忌声明", "资质与性别偏好", "隐私合规与SOS保障"],
    privacySensitive: true,
    guided: [
      { key: "serviceItem", question: "想做哪个项目？", options: ["肩颈调理", "全身推拿", "运动放松", "全身SPA"], required: true, widget: "chips", step: 1 },
      { key: "duration", question: "服务时长多久？", options: ["45分钟", "60分钟", "90分钟", "120分钟"], required: true, widget: "chips", step: 1 },
      { key: "contraindication", question: "有伤病或禁忌部位吗？", options: ["没有", "腰部不适", "颈部不适"], required: false, step: 2 },
      { key: "therapistPref", question: "对技师有什么偏好？", options: ["不限", "女性技师优先", "男性技师优先"], required: false, widget: "chips", step: 2 },
      { key: "supplies", question: "耗材谁准备？", options: ["技师自带耗材", "自己准备"], required: false, widget: "toggle", step: 5 },
    ],
    stages: [{ title: "服务完成", weightPct: 100, acceptance: "服务结束确认 + 双边评价" }],
    responsibilities: ["技师持证上门并按约定项目与时长服务，自带约定耗材", "严格遵守隐私与身体边界，突发不适立即停止并协助联系家属"],
    breachNotes: ["爽约按规则赔付并计入信用", "合规边界争议以录音与行程记录为准，SOS 通道全程可用"],
  },
  {
    key: "appliance",
    scene: "家电维修",
    patterns: [/维修/, /空调/, /洗衣机/, /冰箱/, /热水器/, /故障/],
    focusTags: ["故障现象描述", "配件归属确认", "保内保外判定"],
    guided: [
      { key: "fault", question: "是什么故障现象？", options: [], required: true, step: 1 },
      { key: "parts", question: "配件谁负责？", options: ["师傅带配件", "对方购配件"], required: false, widget: "chips", step: 2 },
    ],
    stages: [{ title: "上门检测维修", weightPct: 100, acceptance: "维修完成试机确认" }],
    responsibilities: ["师傅上门检测后报价确认再维修", "更换配件的归属与质保按约定执行"],
    breachNotes: ["检测后放弃维修仅支付上门检测费（约定为准）"],
  },
  {
    key: "housekeeping",
    scene: "家政保洁",
    patterns: [/保洁/, /家政/, /清洁/, /收纳/, /做饭/, /阿姨/],
    focusTags: ["到场保洁验收", "工具药剂自备", "贵重物品交代"],
    guided: [
      { key: "scope", question: "保洁范围是哪里？", options: ["厨房深度保洁", "全屋保洁", "收纳整理"], required: true, widget: "chips", step: 1 },
      { key: "tools", question: "工具药剂谁准备？", options: ["自带工具", "对方提供"], required: false, widget: "toggle", step: 5 },
    ],
    stages: [{ title: "上门并完工", weightPct: 100, acceptance: "完工拍照验收确认" }],
    responsibilities: ["按约定范围完成保洁并拍照留痕", "贵重物品提前交代，损坏按约定处理"],
    breachNotes: ["验收不合格可要求返工一次"],
  },
];

const GENERIC_GUIDE: IndustryGuide = {
  key: "generic",
  scene: "通用服务",
  patterns: [],
  focusTags: ["按约履约", "完工验收留痕"],
  guided: [
    { key: "specialReq", question: "还有没有其他特别要求或注意事项？", options: [], required: false, step: 5 },
    { key: "invoice", question: "需要开发票吗？", options: ["不需要", "需要发票"], required: false, widget: "toggle", step: 5 },
  ],
  stages: [{ title: "服务完成", weightPct: 100, acceptance: "验收确认后放款" }],
  responsibilities: ["按约定内容与时间履约并留存交付凭证"],
  breachNotes: ["爽约与违约按平台统一规则处理"],
};

/* ============ 8C 意图切换判定（switch_demand）：中途换品类必须整单重置 ============ */

export interface IntentSwitchDetection {
  switch: boolean;
  /** 命中新品类指南 key。 */
  matchedKey?: string;
  /** 新品类场景名（气泡承接文案用）。 */
  newCategoryLabel?: string;
  /** 上一单类目原文。 */
  previousCategory?: string;
}

const SWITCH_PHRASE_RE = /(换成|改成|切换|改发|重新发|我要发|换一个|改作|其实是|先不[要做]|算了[，,]?换)/;

/** 在文本中找出第一个命中的行业指南（场景名直呼或关键词命中）。 */
export function matchIndustryInText(text: string): IndustryGuide | null {
  const t = String(text ?? "");
  if (!t) return null;
  for (const g of INDUSTRY_GUIDES) {
    if (t.includes(g.scene) || g.patterns.some((re) => re.test(t))) return g;
  }
  return null;
}

/**
 * 确定性切换判定：草案已有类目时，用户本轮输入命中不同品类，
 * 且（整句较短像品类词本身，或带明确切换措辞）→ switch_demand。
 * 同类目内作答（命中同一指南）永不误判。
 */
export function detectIntentSwitch(prev: TalkDraft, text: string): IntentSwitchDetection {
  const t = String(text ?? "").trim();
  if (!prev.category || !t) return { switch: false };
  const prevGuide = resolveIndustryGuide(`${prev.category} ${prev.note}`);
  const matched = matchIndustryInText(t);
  if (!matched || matched.key === prevGuide.key) return { switch: false };
  const isWholePhrase = t.length <= 18;
  if (!isWholePhrase && !SWITCH_PHRASE_RE.test(t)) return { switch: false };
  return {
    switch: true,
    matchedKey: matched.key,
    newCategoryLabel: matched.scene,
    previousCategory: prev.category,
  };
}

/** 切换时清洗补丁：新品类名绝不许落进 area/notes（上一轮追问字段的串扰在此切断）。 */
export function scrubPatchForSwitch(
  patch: TalkDraft,
  detection: IntentSwitchDetection,
  rawText: string,
): TalkDraft {
  const label = detection.newCategoryLabel ?? "";
  const isCategoryPhrase = (s: string): boolean => {
    const v = s.trim();
    if (!v) return false;
    if (v === rawText.trim()) return true;
    if (label && (v === label || label.includes(v) || v.includes(label))) return true;
    return false;
  };
  const area = isCategoryPhrase(patch.area) ? "" : patch.area;
  const noteParts = patch.note
    .split("；")
    .map((s) => s.trim())
    .filter((s) => s && !isCategoryPhrase(s));
  // 8C 实测加固：LLM 完全可能无视切换指令、把旧类目与旧字段回声回来（如 category=上门按摩、time=90分钟）。
  // 整句即品类词时补丁整单作废，只保留强制的新类目；带细节的切换句则强制新类目、其余字段经清洗保留。
  const wholePhrase = rawText.trim().length <= 18 && !/\d|预算|元|点[钟]|时/.test(rawText);
  if (wholePhrase) {
    return { category: label || patch.category, time: "", area: "", budgetYuan: 0, note: "" };
  }
  return {
    ...patch,
    category: label || patch.category,
    area,
    note: noteParts.join("；"),
  };
}

/* ============ 9 批复杂度门禁：简单单次禁拆期，复杂任务才允许多阶段 ============ */

/** 复杂任务文本信号（全屋/水电/防水/多天/多工序等长周期多工序特征）。 */
export const COMPLEX_TEXT_RE = /全屋|水电|防水|多天|多工序|多阶段|分期|长期服务|连续\s*\d|整体装修|泥木|油漆|吊顶|陪护数日|住院陪护/;

export function hasComplexitySignals(text: string): boolean {
  return COMPLEX_TEXT_RE.test(String(text ?? ""));
}

/** 按类目+备注文本命中行业指南（自由文本，长尾回落通用）。 */
export function resolveIndustryGuide(corpus: string): IndustryGuide {
  const text = String(corpus ?? "");
  for (const g of INDUSTRY_GUIDES) {
    if (g.patterns.some((re) => re.test(text))) return g;
  }
  return GENERIC_GUIDE;
}

export function extractGuidedValue(options: string[], corpus: string): string {
  for (const o of options) if (o && corpus.includes(o)) return o;
  return "";
}

/** 行业引导问题（含从已收集文本中抽到的值；LLM 版本优先时由 normalize 侧合并）。 */
export function buildGuidedFields(draft: TalkDraft, guide: IndustryGuide): GuidedField[] {
  const corpus = `${draft.category} ${draft.note} ${draft.area} ${draft.time}`;
  const base = guide.guided.map((g) => ({
    key: g.key,
    question: g.question,
    options: [...g.options],
    required: g.required,
    value: extractGuidedValue(g.options, corpus),
    ...(g.widget ? { widget: g.widget } : {}),
    ...(typeof g.step === "number" ? { step: g.step } : {}),
  }));
  // 10 批 step5 收尾项：指南未自带特别要求题时统一附加（没有可直接跳过并发布）。
  if (!base.some((g) => g.key === "specialReq")) {
    base.push({
      key: "specialReq",
      question: "还有没有其他特别要求或注意事项？",
      options: [],
      required: false,
      value: "",
      widget: "text",
      step: 5,
    });
  }
  return base;
}

export function buildDomainProfile(draft: TalkDraft, guide: IndustryGuide): DomainProfile {
  return {
    scene: draft.category.trim() ? guide.scene : guide.scene,
    focusTags: [...guide.focusTags],
  };
}

export function buildLiveProtocolPreview(
  draft: TalkDraft,
  guide: IndustryGuide,
  stages: SuggestedStage[],
): LiveProtocolPreview {
  const titleCore = draft.category.trim() || guide.scene;
  return {
    title: `${titleCore} · 智能协议草案`,
    responsibilities: [...guide.responsibilities],
    acceptanceRules: stages.map((s) => `${s.title}（${s.weightPct}%）：${s.acceptance}`),
    breachNotes: [...guide.breachNotes],
  };
}

/* ---- LLM 输出的毒丸围栏（extras 三件套） ---- */

function cleanStrList(v: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== "string") continue;
    const s = item.trim().slice(0, maxLen);
    if (s) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function normalizeDomainProfile(raw: unknown): DomainProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const scene = typeof r.scene === "string" ? r.scene.trim().slice(0, 40) : "";
  const focusTags = cleanStrList(r.focusTags, 6, 24);
  if (!scene && focusTags.length === 0) return null;
  return { scene: scene || "通用服务", focusTags };
}

export function normalizeGuidedFields(raw: unknown): GuidedField[] | null {
  if (!Array.isArray(raw)) return null;
  const out: GuidedField[] = [];
  for (let i = 0; i < raw.length && out.length < 8; i++) {
    const item = raw[i] as Record<string, unknown> | null;
    if (!item || typeof item !== "object") continue;
    const question = typeof item.question === "string" ? item.question.trim().slice(0, 80) : "";
    if (!question) continue;
    const widget = normalizeGuidedWidget(item.widget ?? item.component);
    const stepRaw = Number(item.step);
    out.push({
      key: typeof item.key === "string" && item.key.trim() ? item.key.trim().slice(0, 32) : `field_${i}`,
      question,
      options: cleanStrList(item.options, 6, 20),
      required: item.required === true,
      value: typeof item.value === "string" ? item.value.trim().slice(0, 60) : "",
      ...(widget ? { widget } : {}),
      ...(Number.isInteger(stepRaw) && stepRaw >= 1 && stepRaw <= 5 ? { step: stepRaw } : {}),
    });
  }
  return out.length > 0 ? out : null;
}

export function normalizeSuggestedStages(raw: unknown): SuggestedStage[] | null {
  if (!Array.isArray(raw)) return null;
  const out: SuggestedStage[] = [];
  for (const item of raw) {
    const o = item as Record<string, unknown> | null;
    if (!o || typeof o !== "object") continue;
    const title = typeof o.title === "string" ? o.title.trim().slice(0, 24) : "";
    const weightPct = Number(o.weightPct);
    if (!title || !Number.isFinite(weightPct) || weightPct <= 0) continue;
    out.push({
      title,
      weightPct: Math.round(weightPct),
      acceptance: typeof o.acceptance === "string" ? o.acceptance.trim().slice(0, 80) : "验收确认",
    });
    if (out.length >= 3) break;
  }
  if (out.length === 0) return null;
  const sum = out.reduce((s, x) => s + x.weightPct, 0);
  if (sum !== 100) {
    if (sum <= 0) return null;
    const rest = 100 - out.slice(0, -1).reduce((s, x) => s + x.weightPct, 0);
    if (rest <= 0) return null;
    out[out.length - 1] = { ...out[out.length - 1], weightPct: rest };
  }
  return out;
}

export function normalizeLiveProtocolPreview(raw: unknown): LiveProtocolPreview | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const title = typeof r.title === "string" ? r.title.trim().slice(0, 60) : "";
  const responsibilities = cleanStrList(r.responsibilities, 4, 80);
  const acceptanceRules = cleanStrList(r.acceptanceRules, 4, 80);
  const breachNotes = cleanStrList(r.breachNotes, 4, 80);
  if (!title && responsibilities.length === 0 && acceptanceRules.length === 0) return null;
  return { title: title || "智能协议草案", responsibilities, acceptanceRules, breachNotes };
}

/* ---- 6 批：拍照识物联动（现场事实 → 引导项 + 每期对比照验收 + 预览验收规则） ---- */

/**
 * 把照片识别事实同步进引导/分期/预览（纯函数，不改入参）：
 * - guidedFields 增/更 siteFacts 项（值＝事实串，发单桥据此落 bizParams.domainFocus）；
 * - suggestedStages 每期验收标准追加「完工现场对比照片」要求（合同期据此验收）；
 * - liveProtocolPreview.acceptanceRules 置顶验收凭证条。
 * 无事实时原样返回（引用不变，调用方零感知）。
 */
export function applyPhotoEvidence(input: {
  guidedFields: GuidedField[];
  suggestedStages: SuggestedStage[];
  liveProtocolPreview: LiveProtocolPreview;
  photoFacts: string[];
}): {
  guidedFields: GuidedField[];
  suggestedStages: SuggestedStage[];
  liveProtocolPreview: LiveProtocolPreview;
} {
  const facts = input.photoFacts
    .map((f) => (typeof f === "string" ? f.trim().slice(0, 60) : ""))
    .filter(Boolean)
    .slice(0, MAX_PHOTO_FACTS);
  if (facts.length === 0) return input;
  const value = facts.join("；");
  const hasSite = input.guidedFields.some((g) => g.key === SITE_FACTS_KEY);
  const guidedFields = hasSite
    ? input.guidedFields.map((g) => (g.key === SITE_FACTS_KEY ? { ...g, value } : g))
    : [
        ...input.guidedFields,
        {
          key: SITE_FACTS_KEY,
          question: "现场照片识别",
          options: [],
          required: false,
          value,
          widget: "text" as GuidedWidgetKind,
        },
      ];
  const suggestedStages = input.suggestedStages.map((s) =>
    s.acceptance.includes("对比照片")
      ? s
      : { ...s, acceptance: `${s.acceptance}；${COMPLETION_PHOTO_ACCEPTANCE}` },
  );
  const rules = input.liveProtocolPreview.acceptanceRules;
  const liveProtocolPreview = rules.some((r) => r.includes("对比照片"))
    ? input.liveProtocolPreview
    : {
        ...input.liveProtocolPreview,
        acceptanceRules: [`验收凭证：${COMPLETION_PHOTO_ACCEPTANCE}`, ...rules].slice(0, 6),
      };
  return { guidedFields, suggestedStages, liveProtocolPreview };
}
