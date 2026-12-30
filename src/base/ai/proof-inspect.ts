/**
 * 履约 AI 视觉初检纯层（6 批第四层）。
 * 红线：初检仅供展示参考，绝不自动放款——本模块只产出提示文案，状态跃迁仍由买家点确认。
 * Pure + unit-testable; no runtime imports.
 */
import { extractJsonObject } from "./json-extract.ts";
import { scrubPiiForModel } from "../risk/pii-scrub.ts";

export const INSPECT_MAX_IMAGES = 3;
export const INSPECT_MAX_IMAGE_BYTES = 700_000;
export const INSPECT_FALLBACK_HINT =
  "AI 初检暂时不可用（无图片或模型未接通），请按本期验收标准亲自核对凭证后再决定是否放款。";

export interface InspectProofHint {
  verdictHint: string;
  matchedPoints: string[];
  riskPoints: string[];
}

function cleanList(v: unknown, maxItems: number, maxLen: number): string[] {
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

/** 图片入参围栏：只收 data:image 数据串（体积上限同 interpret），其余一律丢弃走降级。 */
export function sanitizeInspectImages(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string" || !v.startsWith("data:image/")) continue;
    const comma = v.indexOf(",");
    if (comma < 0) continue;
    if (v.length - comma - 1 > Math.ceil((INSPECT_MAX_IMAGE_BYTES * 4) / 3) + 64) continue;
    out.push(v);
    if (out.length >= INSPECT_MAX_IMAGES) break;
  }
  return out;
}

export function sanitizeInspectDescription(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().replace(/```/g, "").slice(0, 500) : "";
}

/** 7B 存证图围栏：只收有界压缩 dataURL（≤3 张、单图 ≤260K 字符 ≈195KB），供 evidence_log 存证与初检取图。 */
export const MAX_STORED_IMAGES = 3;
export const MAX_STORED_IMAGE_CHARS = 260_000;

export function sanitizeStoredProofImages(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string") continue;
    if (!v.startsWith("data:image/")) continue;
    if (v.length > MAX_STORED_IMAGE_CHARS) continue;
    out.push(v);
    if (out.length >= MAX_STORED_IMAGES) break;
  }
  return out;
}

/** LLM 初检结果围栏：verdictHint 必填收口，符合点/风险点各 ≤4 条（4B：统一严格提取 + 出参脱敏）。 */
export function parseInspectProofResult(content: string): InspectProofHint | null {
  const r = extractJsonObject<Record<string, unknown>>(content);
  if (!r) return null;
  const verdictHint = typeof r.verdictHint === "string" ? scrubPiiForModel(r.verdictHint.trim()).slice(0, 60) : "";
  const matchedPoints = cleanList(r.matchedPoints, 4, 80).map((s) => scrubPiiForModel(s));
  const riskPoints = cleanList(r.riskPoints, 4, 80).map((s) => scrubPiiForModel(s));
  if (!verdictHint && matchedPoints.length === 0 && riskPoints.length === 0) return null;
  return {
    verdictHint: verdictHint || "需买家重点核对",
    matchedPoints,
    riskPoints,
  };
}

/** 初检提示词（验收标准 + 发单现场事实 + 交付说明 → 客观中文提示）。 */
export function buildInspectPrompt(args: {
  acceptanceStandard: string;
  sceneFacts: string[];
  description: string;
}): string {
  const facts = args.sceneFacts.filter(Boolean).slice(0, 3).join("；");
  return [
    "你是履约凭证初检助手。对比交付图片与本期验收标准，只做客观提示，不做放款结论。",
    `本期验收标准：${args.acceptanceStandard || "按协议约定交付验收"}`,
    facts ? `发单时现场情况：${facts}` : "",
    args.description ? `交付说明：${args.description}` : "",
    '只回 JSON：{"verdictHint":"一句话总评","matchedPoints":["符合标准之处"],"riskPoints":["需买家重点肉眼核对的风险点"]}',
    "每类最多 3 条、每条 40 字内；看不清或无法判断时如实写进 riskPoints，不要臆测。",
  ]
    .filter(Boolean)
    .join("\n");
}
