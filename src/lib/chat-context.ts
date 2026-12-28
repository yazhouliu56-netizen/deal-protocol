/**
 * /api/chat 上下文收口纯函数（第 4 刀极省算力）：
 * - 窗口截断：只带最近 N 条消息（默认 6 轮 = 12 条），聊 50 轮算力恒定；
 * - 草案摘要：从历史 [PROTOCOL_JSON] 或客户端草案中只留白名单槽位（脱敏+截断），
 *   以精简 JSON 随动态尾段上行，避免全量历史重复分析；
 * - 零算力快路径：纯空白/极短固定寒暄/致谢直接回预设短句，不惊动大模型。
 * 本文件无 IO；脱敏统一走入模前 scrub（宪法 #8）。
 */
import { scrubPiiForModel } from "@/base/risk/pii-scrub";

export const CHAT_WINDOW_MESSAGES = 12;

/** 只保留最近 window 条（系统消息由服务端统一持有，调用方应先行剔除客户端 system）。 */
export function windowChatMessages<T>(messages: T[], window = CHAT_WINDOW_MESSAGES): T[] {
  if (!Array.isArray(messages) || messages.length <= window) return messages ?? [];
  return messages.slice(-window);
}

const SUMMARY_STRING_KEYS = ["category", "pricing_type", "service_time", "address_hint", "therapist_preference"] as const;
const SUMMARY_LIST_KEYS = ["special_requirements", "compliance_clauses"] as const;
const MAX_STR = 60;
const MAX_LIST_ITEMS = 5;
const MAX_ITEM = 60;

function cleanStr(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = scrubPiiForModel(v).trim().slice(0, MAX_STR);
  return s || null;
}

function cleanList(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out = v
    .slice(0, MAX_LIST_ITEMS)
    .map((x) => (typeof x === "string" ? scrubPiiForModel(x).trim().slice(0, MAX_ITEM) : ""))
    .filter(Boolean);
  return out.length ? out : null;
}

/** 任意草案对象 → 白名单精简摘要（无有效槽位返回 null）。 */
export function sanitizeDraftSummary(input: unknown): Record<string, unknown> | null {
  if (!input || typeof input !== "object") return null;
  const src = input as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of SUMMARY_STRING_KEYS) {
    const v = cleanStr(src[k]);
    if (v) out[k] = v;
  }
  const budget = Number(src.budget);
  if (Number.isFinite(budget) && budget > 0) out.budget = Math.round(budget);
  const duration = Number(src.duration_minutes);
  if (Number.isFinite(duration) && duration > 0) out.duration_minutes = Math.round(duration);
  for (const k of SUMMARY_LIST_KEYS) {
    const v = cleanList(src[k]);
    if (v) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** 从对话文本里提取最近一个 [PROTOCOL_JSON] 块并收为摘要。 */
export function extractDraftSummary(texts: Array<string | null | undefined>): Record<string, unknown> | null {
  for (let i = texts.length - 1; i >= 0; i--) {
    const t = texts[i];
    if (!t) continue;
    const m = t.match(/\[PROTOCOL_JSON\]([\s\S]*?)\[\/PROTOCOL_JSON\]/);
    if (!m) continue;
    try {
      const summary = sanitizeDraftSummary(JSON.parse(m[1]));
      if (summary) return summary;
    } catch {
      continue;
    }
  }
  return null;
}

/** 精简摘要 → 动态尾段文本（空摘要返回空串）。 */
export function draftSummaryPromptText(summary: Record<string, unknown> | null): string {
  if (!summary) return "";
  return `【当前需求草案摘要】${JSON.stringify(summary)}\n（已知槽位不要重复追问；本轮只推进一个最关键缺口，复杂明细留给草案卡展示。）`;
}

const GREETINGS = new Set(["你好", "您好", "hi", "hello", "哈喽", "在吗", "在么", "在不在"]);
const THANKS = new Set(["谢谢", "感谢", "多谢", "谢谢你", "感谢你"]);

/**
 * 零算力快路径：仅当整条消息是纯空白/极短固定寒暄/固定致谢时回预设短句。
 * 带任何实际诉求的句子一律返回 null 走正常模型链。
 */
export function fastPathReply(rawText: string | null | undefined): string | null {
  const t = (rawText ?? "").trim();
  if (!t || /^[\s。！？、，,.!?~～…·]+$/.test(t)) {
    return "我在呢，你慢慢说，想办的事直接讲一句就行。";
  }
  const normalized = t.replace(/[。！？、，,.!?~～\s]/g, "").toLowerCase();
  if (GREETINGS.has(normalized)) return "在呢。你想办什么事，直接说一句就行。";
  if (THANKS.has(normalized)) return "不客气。事情有新进展再叫我就行。";
  return null;
}
