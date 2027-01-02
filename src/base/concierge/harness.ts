/**
 * 管家工具推理环纯核（第 5 切片）：5 个只读工具白名单 + 双轨规划路由 +
 * 自动记忆蒸馏与长对话折叠。纯 TS，仅依赖同层 space-projector 的 PII 清洗，零 IO。
 * 安全铁律：每轮至多 3 个工具；游客仅允许行情工具；写操作工具名一律拒绝。
 */
import { stripPotentialPiiText } from "./space-projector";
export const CONCIERGE_READ_TOOLS = [
  "lookup_active_orders",
  "lookup_settled_history",
  "check_fixed_providers_status",
  "estimate_category_market",
  "inspect_household_profile",
] as const;
export type ConciergeReadTool = (typeof CONCIERGE_READ_TOOLS)[number];
export const TOOL_LABELS: Record<ConciergeReadTool, string> = {
  lookup_active_orders: "核查订单进展",
  lookup_settled_history: "核查已结案记录",
  check_fixed_providers_status: "核查固定熟人在线状态",
  estimate_category_market: "核查行情与附近供给",
  inspect_household_profile: "核查家庭档案与长期委托",
};
/** 游客唯一允许的只读工具（行情为公开聚合信息，不碰任何个人数据）。 */
export const GUEST_ALLOWED_TOOLS: ConciergeReadTool[] = ["estimate_category_market"];
export interface ToolCall {
  tool: ConciergeReadTool;
  reason?: string;
}
/** 前端步骤条与气泡胶囊共用的审计行（服务端真实查阅摘要，绝不含 PII/UUID）。 */
export interface ToolTraceStep {
  tool: ConciergeReadTool;
  label: string;
  summary: string;
}
const WRITE_HINT = /create|delete|update|remove|publish|pay|select|assign|insert|drop|send|book_use/i;
export function isReadToolName(name: unknown): name is ConciergeReadTool {
  return typeof name === "string" && (CONCIERGE_READ_TOOLS as readonly string[]).includes(name);
}
/**
 * 白名单校验证器：未登记工具、写操作工具名一律剔除；每轮至多 3 个并去重；
 * 游客强制只保留 estimate_category_market。
 */
export function validateToolPlan(calls: unknown, isGuest: boolean): ToolCall[] {
  if (!Array.isArray(calls)) return [];
  const out: ToolCall[] = [];
  const seen = new Set<string>();
  for (const raw of calls) {
    const name = typeof raw === "string" ? raw : (raw as { tool?: unknown; name?: unknown } | null)?.tool ?? (raw as { name?: unknown } | null)?.name;
    if (typeof name !== "string" || WRITE_HINT.test(name) && !isReadToolName(name)) continue;
    if (!isReadToolName(name)) continue;
    if (isGuest && !GUEST_ALLOWED_TOOLS.includes(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push({ tool: name, reason: raw && typeof raw === "object" ? String((raw as { reason?: unknown }).reason ?? "").slice(0, 80) || undefined : undefined });
    if (out.length >= 3) break;
  }
  return out;
}
const FAST_TRACK_PATTERNS: Array<{ tool: ConciergeReadTool; re: RegExp }> = [
  { tool: "check_fixed_providers_status", re: /固定熟人|熟人.*在线|阿姨.*在线|师傅.*在线|在线状态|谁在线|在不在线/ },
  { tool: "lookup_active_orders", re: /我的订单|订单进展|进展到哪|报价.*(到|进展|选)|第几波|波次|待托管|待付款|订单.*状态/ },
  { tool: "lookup_settled_history", re: /上次花了|花了多少|已结案|已结算|安心简报|安全简报|上次.*简报|之前.*多少钱/ },
  { tool: "estimate_category_market", re: /大概多少钱|市场价|行情|参考价|附近.*(师傅|服务)|附近有没有|周边.*供给|多少钱.*(?:正常|合理)/ },
  { tool: "inspect_household_profile", re: /记得我家|我家.*(习惯|偏好|禁忌)|家庭档案|长期委托|周期委托|有哪些.*(委托|习惯)|我的习惯/ },
];
/** 0ms 确定性快轨：明确查询意图直接命中对应只读工具，不等大模型规划。 */
export function matchToolsFastTrack(userMessage: string): ToolCall[] {
  const text = typeof userMessage === "string" ? userMessage : "";
  const hits: ToolCall[] = [];
  for (const p of FAST_TRACK_PATTERNS) {
    if (p.re.test(text)) hits.push({ tool: p.tool });
    if (hits.length >= 3) break;
  }
  return hits;
}
/** 解析规划器输出的 JSON 工具计划（容忍代码块/前后缀文字），并过白名单与游客隔离。 */
export function parseToolPlanJson(raw: unknown, isGuest: boolean): ToolCall[] {
  if (typeof raw !== "string") return [];
  const start = raw.indexOf("{") >= 0 && raw.indexOf("[") >= 0 ? Math.min(raw.indexOf("{"), raw.indexOf("[")) : Math.max(raw.indexOf("{"), raw.indexOf("["));
  const end = Math.max(raw.lastIndexOf("}"), raw.lastIndexOf("]"));
  if (start < 0 || end <= start) return [];
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { tools?: unknown }).tools)
        ? ((parsed as { tools: unknown[] }).tools)
        : [];
    return validateToolPlan(list, isGuest);
  } catch {
    return [];
  }
}
/** 是否值得走一次轻量大模型规划（查询/建议类问句才，闲聊不规划）。 */
export function shouldPlanTools(userMessage: string): boolean {
  return /查|看一下|核查|哪些|多少|有没有|记得|进展|状态|在线|推荐|行情|大概|适合|靠谱/.test(userMessage ?? "");
}
export interface HarnessMessage {
  role: string;
  content: string;
  createdAt?: string | null;
}
export interface DistilledMemoryItem {
  id: string;
  key: string;
  category: string;
  summary: string;
  source: string;
  updatedAt: string;
}
export const DISTILLED_MEMORY_LIMIT = 20;
interface HabitRule {
  re: RegExp;
  key: string;
  category: string;
  build: (m: RegExpMatchArray, clean: string) => string;
}
const WEEKDAY_CN = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const HABIT_RULES: HabitRule[] = [
  {
    re: /(周末|星期六|星期天|周六|周日)[^，。]{0,12}?(上午|早上|下午|晚上|中午)?/,
    key: "preferred_weekend_time",
    category: "时间偏好",
    build: (m) => `偏好周末${m[2] ?? "办理"}安排服务`,
  },
  {
    re: /(避开|不要|别约|尽量不选)[^，。]{0,10}(午休|中午|两点|下午两点|睡午觉)/,
    key: "avoid_lunch_rest",
    category: "时间偏好",
    build: () => "尽量避开午休时段上门",
  },
  {
    re: /(喜欢|偏好|习惯)[^，。]{0,8}(上午|下午|晚上|早上)/,
    key: "preferred_time_slot",
    category: "时间偏好",
    build: (m) => `偏好${m[2]}办理服务`,
  },
  {
    re: /(预算|花费)[^，。]{0,6}?([\d一二三四五六七八九十百千]+)\s*(元|块)?\s*(左右|以内|上下)?/,
    key: "common_budget",
    category: "预算习惯",
    build: (m) => `常用预算约 ${m[2]}${m[3] ?? "元"}${m[4] ?? ""}`.trim(),
  },
  {
    re: /(不要|别|不喜欢|忌)[^，。]{0,6}(推销|营销|广告)/,
    key: "no_sales_pitch",
    category: "沟通偏好",
    build: () => "不希望被推销打扰",
  },
  {
    re: /(需要|想要|希望)[^，。]{0,10}(提前|安静|同性别|女性服务者|男性服务者)/,
    key: "service_preference",
    category: "沟通偏好",
    build: (m) => `服务偏好：需要${m[2]}`,
  },
  {
    re: /(家里有|养了|有只|有条)[^，。]{0,8}(猫|狗|宠物)/,
    key: "household_pet",
    category: "家庭情况",
    build: (m) => `家中有宠物（${m[2]}），上门时请留意`,
  },
  {
    re: /(每周|每两周|每月)[^，。]{0,6}(周[一二三四五六日天]|上午|下午|晚上)?/,
    key: "recurring_preference",
    category: "时间偏好",
    build: (m) => `偏好${m[1]}${m[2] ?? "定期"}办理周期服务`,
  },
];
function memoryIdFor(key: string, summary: string, existingCount: number, extraIndex: number): string {
  let hash = 0;
  for (const ch of `${key}:${summary}`) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `distilled-${key}-${hash.toString(36)}-${existingCount + extraIndex}`;
}
/**
 * 从用户输入中确定性提炼非敏感长期习惯：先 PII 擦洗（手机号/证件串/门牌/URL/敏感词），
 * 再按习惯规则匹配、与既有条目按 key+summary 去重，总量上限 20 条。
 */
export function extractDistilledMemoryCandidates(
  messages: HarnessMessage[],
  existingItems: DistilledMemoryItem[],
  nowIso?: string,
): DistilledMemoryItem[] {
  const existing = Array.isArray(existingItems) ? existingItems : [];
  const seen = new Set(existing.map((i) => `${i.key}::${i.summary}`));
  const out: DistilledMemoryItem[] = [];
  const updatedAt = nowIso ?? new Date().toISOString();
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (msg.role !== "user") continue;
    const clean = stripPotentialPiiText(msg.content);
    if (!clean) continue;
    for (const rule of HABIT_RULES) {
      const m = clean.match(rule.re);
      if (!m) continue;
      const summary = stripPotentialPiiText(rule.build(m, clean)).slice(0, 80);
      if (!summary) continue;
      const dedupeKey = `${rule.key}::${summary}`;
      if (seen.has(dedupeKey)) continue;
      if (existing.length + out.length >= DISTILLED_MEMORY_LIMIT) return out;
      seen.add(dedupeKey);
      out.push({
        id: memoryIdFor(rule.key, summary, existing.length, out.length),
        key: rule.key,
        category: rule.category,
        summary,
        source: "对话提炼",
        updatedAt,
      });
    }
  }
  return out;
}
export interface CompactionResult {
  /** 折叠后送入模型的近期原文（最近 keepTail 条）。 */
  messages: HarnessMessage[];
  /** 结构化压缩摘要（未超窗时原样透传 existingSummary）。 */
  summary: string | null;
  compacted: boolean;
  foldedCount: number;
  compactedUntilAt: string | null;
}
const EVENT_WORDS = /已发起|已结案|已结算|锁定|已付款|托管付款|合同|报价|简报|复查|搬家|装修/;
const PREF_WORDS = /喜欢|偏好|习惯|预算|避开|不要|禁忌|忌|宠物|猫|狗/;
function structuredSummaryOf(folded: HarnessMessage[]): string {
  const prefs: string[] = [];
  const events: string[] = [];
  for (const m of folded) {
    const clean = stripPotentialPiiText(m.content).slice(0, 90);
    if (!clean) continue;
    if (m.role === "user" && PREF_WORDS.test(clean) && prefs.length < 5) prefs.push(clean);
    if (EVENT_WORDS.test(clean) && events.length < 5) events.push(clean);
  }
  const parts: string[] = ["更早的对话摘要（折叠原文仍保留在记录中）："];
  if (prefs.length) parts.push(`提到的偏好：${prefs.join("；")}`);
  if (events.length) parts.push(`重要进展：${events.join("；")}`);
  if (!prefs.length && !events.length) parts.push("聊过大体需求与服务安排，细节已在近期对话中衔接。");
  return parts.join("\n").slice(0, 1200);
}
/**
 * 长对话折叠：活跃消息超过 30 条时把更早历史浓缩为结构化摘要，仅保留最近 keepTail 条原文。
 * 仅作用于喂给 AI 的上下文窗口——原消息行不删、不改。
 */
export function buildCompactionWindow(
  messages: HarnessMessage[],
  existingSummary: string | null | undefined,
  keepTail = 24,
): CompactionResult {
  const list = Array.isArray(messages) ? messages : [];
  const tail = Math.max(1, Math.min(keepTail, 30));
  if (list.length <= 30) {
    return { messages: list, summary: existingSummary ?? null, compacted: false, foldedCount: 0, compactedUntilAt: null };
  }
  const folded = list.slice(0, list.length - tail);
  const fresh = structuredSummaryOf(folded);
  const summary = existingSummary ? `${existingSummary}\n${fresh}`.slice(-1600) : fresh;
  const lastFolded = folded[folded.length - 1];
  return {
    messages: list.slice(list.length - tail),
    summary,
    compacted: true,
    foldedCount: folded.length,
    compactedUntilAt: lastFolded?.createdAt ?? null,
  };
}
export { WEEKDAY_CN };
