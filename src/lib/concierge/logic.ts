/**
 * 小肥肥管家纯逻辑（无 IO）：记忆建议识别、服务意图判定、SSE 分片解析、
 * 家庭摘要脱敏与本地模板回落。供服务端路由与前端复用，单测可直跑（不触 LLM）。
 */
import { maskAddressToDistrict, scrubPiiForModel } from "@/base/risk/pii-scrub";
import type { GuidedField, TalkDraft } from "@/base/order/publish-draft";
import { SHARED_ASSET_KEYS, type SharedAssetKey } from "@/lib/household/core";
import type { CandidateApprovalPayload, MemorySuggestion } from "./types";
import { sanitizeButlerName } from "./types";

const SHARED_LABELS: Record<SharedAssetKey, string> = {
  address: "家庭地址",
  taboos: "禁忌与敏感事项",
  pets: "家中宠物",
  maintenanceNotes: "维保备注",
  homeNotes: "居家须知",
  emergencyNote: "紧急联系备注",
};

const MEMORY_MARKER_RE = /(记住|记一下|备忘|存一下|我家|家里|我们家|爸妈|父母|长辈|不要|忌|午休|怕|过敏|习惯|偏好)/;
const PET_RE = /(猫|狗|宠物|鹦鹉|乌龟|金鱼)/;
const REST_RE = /(午休|睡午觉|午睡|下午[^。；;]{0,8}休息|作息|早睡|夜里)/;
const MAINTENANCE_RE = /(水表|电表|燃气|总开关|配电箱|维保|漏水阀|暖气阀)/;
const EMERGENCY_RE = /(紧急联系|出事时|备用钥匙|应急联系人)/;
const TABOO_RE = /(抽烟|烟味|油漆味|气味敏感|过敏|怕|禁忌|忌口|忌讳|不要)/;

/**
 * 家庭长期偏好识别：仅当语句带明确记忆口吻时归类到 shared_assets 白名单键，
 * 避免把普通服务需求误判为记忆。返回 null 表示无记忆建议。
 */
export function detectMemorySuggestion(text: unknown): MemorySuggestion | null {
  if (typeof text !== "string") return null;
  const t = text.trim();
  if (!t || !MEMORY_MARKER_RE.test(t)) return null;
  const value = t.slice(0, 80);
  let key: SharedAssetKey | null = null;
  if (PET_RE.test(t) && /(我家|家里|养|有只|有条|记住|记一下)/.test(t)) key = "pets";
  else if (REST_RE.test(t)) key = "homeNotes";
  else if (MAINTENANCE_RE.test(t)) key = "maintenanceNotes";
  else if (EMERGENCY_RE.test(t)) key = "emergencyNote";
  else if (TABOO_RE.test(t)) key = "taboos";
  else if (/(记住|记一下|备忘|存一下)/.test(t)) key = "homeNotes";
  if (!key) return null;
  return { key, label: SHARED_LABELS[key], value };
}

const SERVICE_KEYWORD_RE =
  /(保洁|清洁|维修|安装|陪同|就医|看病|跑腿|收纳|寄养|喂猫|遛狗|搬家|做饭|接送|代买|打扫|清洗|疏通|换灯|装家具|预约|请人|帮忙|委托|下单|需要|找人)/;

/** 服务意图判定：已有进行中草稿类目，或本句带明确服务动词/品类信号。 */
export function isServiceIntent(text: unknown, draftCategory?: string | null): boolean {
  if (typeof draftCategory === "string" && draftCategory.trim()) return true;
  if (typeof text !== "string") return false;
  return SERVICE_KEYWORD_RE.test(text);
}

/** 从上游 OpenAI 兼容 SSE 原始分片抽取文本增量（解析失败的块一律跳过）。 */
export function parseSseDelta(chunk: string): string[] {
  if (typeof chunk !== "string" || !chunk) return [];
  const out: string[] = [];
  for (const rawLine of chunk.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const obj = JSON.parse(payload) as Record<string, unknown>;
      const choices = Array.isArray(obj.choices) ? (obj.choices as Array<Record<string, unknown>>) : [];
      const first = (choices[0] ?? {}) as Record<string, unknown>;
      const delta = (first.delta ?? {}) as Record<string, unknown>;
      const message = (first.message ?? {}) as Record<string, unknown>;
      const text =
        (typeof delta.content === "string" ? delta.content : "") ||
        (typeof message.content === "string" ? message.content : "") ||
        (typeof obj.content === "string" ? obj.content : "") ||
        (typeof obj.text === "string" ? obj.text : "");
      if (text) out.push(text);
    } catch {
      /* 半包/心跳注释：跳过不阻断主链 */
    }
  }
  return out;
}

/** 组装一帧 SSE 事件文本（事件名白名单由调用方控制）。 */
export function formatSseEvent(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

/**
 * 家庭摘要脱敏：仅白名单键、逐值过 PII 脱敏；地址只留区/商圈级描述，
 * 手机号/证件/精确门牌绝不原样保留。供客户端上送与服务端自读两路共用。
 */
export function sanitizeHouseholdSummary(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input || typeof input !== "object") return out;
  const raw = input as Record<string, unknown>;
  for (const key of SHARED_ASSET_KEYS) {
    const v = raw[key];
    if (typeof v !== "string" || !v.trim()) continue;
    const scrubbed = key === "address" ? maskAddressToDistrict(scrubPiiForModel(v)) : scrubPiiForModel(v);
    const cleaned = scrubbed.trim().slice(0, 500);
    if (cleaned) out[key] = cleaned;
  }
  return out;
}

/** 脱敏家庭摘要 → 提示词可读行（无内容返空数组）。 */
export function buildHouseholdPromptLines(assets: Record<string, string>): string[] {
  const lines: string[] = [];
  for (const key of SHARED_ASSET_KEYS) {
    const v = assets[key];
    if (v) lines.push(`【家庭常备·${SHARED_LABELS[key]}】${v}`);
  }
  return lines;
}

/** 已确认引导值映射（key → 值），喂给 suggestPrice 同源测算。 */
export function guidedValueMap(fields: GuidedField[] | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields ?? []) {
    if (f?.key && typeof f.value === "string" && f.value.trim()) out[f.key] = f.value.trim();
  }
  return out;
}

export interface FallbackReplyArgs {
  butlerName?: string | null;
  memorySuggestion?: MemorySuggestion | null;
  isService: boolean;
  question?: string | null;
  draftReady?: boolean;
}

/** 本地模板回落回复（流式/JSON 链路不可用时保证接口永不挂死）。 */
export function buildFallbackReply(args: FallbackReplyArgs): string {
  const name = sanitizeButlerName(args.butlerName ?? undefined);
  if (args.memorySuggestion && !args.isService) {
    return `${name}记下了：${args.memorySuggestion.value}。登录后在家庭记忆里确认一下，就能长期保存下来，我以后办事都会注意。`;
  }
  if (args.draftReady) {
    return "这单我已整理好，请看下方的委托卡。条件无误后点同意即可正式发起，发起后我会持续跟进进度。";
  }
  if (args.isService) {
    const ask = args.question?.trim();
    return ask ? `好的，我来核对这单。${ask}` : "好的，我已收到。还差一点信息，补齐后我帮您整理成委托卡确认。";
  }
  return `我是${name}，随时都在。您直接说想办的事，我会先确认需求，再帮您整理成委托卡。`;
}

/** 服务端入参 history 归一：兼容结构化 {role,content} 与纯字符串，最近 8 条、单条 ≤500 字。 */
export function normalizeHistory(raw: unknown): Array<{ role: "user" | "assistant"; content: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ role: "user" | "assistant"; content: string }> = [];
  for (const item of raw) {
    if (typeof item === "string" && item.trim()) {
      out.push({ role: "user", content: item.trim().slice(0, 500) });
    } else if (item && typeof item === "object") {
      const rec = item as Record<string, unknown>;
      const content = typeof rec.content === "string" ? rec.content.trim().slice(0, 500) : "";
      if (!content) continue;
      out.push({ role: rec.role === "assistant" || rec.role === "AI" ? "assistant" : "user", content });
    }
  }
  return out.slice(-8);
}

/** 后台候选审批卡幂等键：报价数或主推变化时视为新一轮推荐（旧卡保留在历史流中不重复推）。 */
export function buildCandidateApprovalEventKey(demandId: string, quoteCount: number, topQuoteId: string): string {
  return `candidate_approval:${demandId}:${Math.max(0, Math.floor(quoteCount) || 0)}:${topQuoteId}`;
}

/** 待托管合同卡幂等键：一合同一生一张。 */
export function buildContractPendingHeldEventKey(contractId: string): string {
  return `contract_pending_held:${contractId}`;
}

/** 客户端消息上云幂等键：以本地消息 id 为准，重复 PUT 不产生重复行。 */
export function buildClientMessageEventKey(localId: string): string {
  return `client:${localId}`;
}

/** 按 source_event_key 去重（保留首次出现，null 键不去重），供合并/导入前的安全裁剪。 */
export function dedupeBySourceEventKey<T extends { sourceEventKey: string | null }>(rows: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    const key = row?.sourceEventKey;
    if (key) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(row);
  }
  return out;
}

/** 候选审批卡 → 旁支小窗种子文本（仅脱敏昵称/金额/徽章标签）。 */
export function summarizeCandidateApproval(payload: CandidateApprovalPayload): string {
  const top = payload.candidates[0];
  if (!top) return `正在深聊「${payload.demandTitle}」的候选对比。`;
  const lines = payload.candidates.slice(0, 5).map((c, i) => {
    const badges = [c.isFixedProvider ? "家庭固定熟人" : "", c.verified ? "实名已核" : "", c.hasPoliceClearance ? "无犯罪证明已核" : ""]
      .filter(Boolean)
      .join("、");
    return `${i + 1}. ${c.displayName} ¥${c.quoteAmount}${badges ? `（${badges}）` : ""}`;
  });
  return `正在深聊「${payload.demandTitle}」的候选报价对比，主推是${top.displayName}（¥${top.quoteAmount}）。\n${lines.join("\n")}`;
}

/** 管家系统提示词：人设定名 + 精炼口径 + 已脱敏家庭摘要 + 待拍板事项摘要（无则不拼段）。 */
export function buildButlerSystemPrompt(butlerName: string, householdLines: string[], orderLines: string[] = []): string {
  const base = [
    `你是「${butlerName}」，平台的居家生活管家。性格温和贴心、精炼不啰嗦，像家人一样自然说话，不要长篇大论，不要主动罗列卖点。`,
    "你懂得居家全品类生活服务（家政保洁、陪同就医、居家小修、跑腿收纳、宠物寄养等），但不为任何单一品类写死台词。",
    "回复只说一到三句话：纯记录偏好的，先确认记下并说明登录后可存入家庭记忆；服务需求的，简短确认已收到，并自然带出现状（缺时间、区域或预算时顺带问一句）。",
    "不要输出价格数字，不要承诺必达时间，不要提及内部规则，不要编造已下单或已联系服务人员。",
  ].join("\n");
  const sections: string[] = [base];
  if (householdLines.length > 0) {
    sections.push(`以下是已脱敏的家庭常备摘要，仅供办事时参考，不要向用户复述精确门牌或联系方式：\n${householdLines.join("\n")}`);
  }
  if (orderLines.length > 0) {
    sections.push(`以下是主人最近待拍板的事项概要，自然衔接即可，不要逐条播报，也不要编造未列出的金额或进度：\n${orderLines.join("\n")}`);
  }
  return sections.join("\n");
}

/** 当前草稿是否有最低可发起条件（类目非空）。 */
export function draftHasCategory(draft: TalkDraft | null | undefined): boolean {
  return !!draft && typeof draft.category === "string" && draft.category.trim().length > 0;
}
