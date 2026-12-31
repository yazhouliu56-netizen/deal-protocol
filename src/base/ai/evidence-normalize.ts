/**
 * 争议证据归一化纯函数（第1C刀）：字符串 / JSONB {text, photos} 对象 / 数组统一提取可读文本，
 * 附带图片凭证数量摘要，并做基础 PII 脱敏与长度截断，杜绝 [object Object] 与长文本撑爆提示词。
 * 纯核：零运行时导入（不引 lib/app/next/react），供议会仲裁、单轨仲裁与和解小法官共用。
 */

export interface NormalizedEvidence {
  text: string;
  photoCount: number;
}

export interface NormalizeEvidenceOptions {
  /** 输出文本最大字符数（超出截断并加省略号，默认 800）。 */
  maxChars?: number;
}

const DEFAULT_MAX_CHARS = 800;

/** 长数字串掩码：保留后4位（身份证/银行卡口径 4+********+4）。 */
function maskLongDigits(m: string): string {
  return `${m.slice(0, 4)}********${m.slice(-4)}`;
}

/** 手机号掩码：前3后4（138****8000）。 */
function maskPhoneDigits(m: string): string {
  return `${m.slice(0, 3)}****${m.slice(-4)}`;
}

/**
 * 基础 PII 脱敏（纯文本面）：长数字串（15–19位银行卡/17+X身份证）先掩码，
 * 再掩码 11 位手机号与邮箱。已掩码文本二次调用幂等（星号打断数字串匹配）。
 */
export function maskEvidencePii(text: string): string {
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "***@***")
    .replace(/(?<!\d)(?:\d{17}[\dXx]|\d{15,19})(?!\d)/g, maskLongDigits)
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, maskPhoneDigits);
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const cap = Math.max(1, Math.floor(maxChars));
  return `${text.slice(0, cap)}…`;
}

function asText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value.map((v) => asText(v)).filter(Boolean).join("；");
  }
  return "";
}

/**
 * 证据归一：提取文本 + 图片计数，脱敏截断。
 * 未识别结构安全回落空文本（绝不输出 [object Object] 或原始 JSON 串）。
 */
export function normalizeEvidence(input: unknown, opts?: NormalizeEvidenceOptions): NormalizedEvidence {
  const maxChars = opts?.maxChars ?? DEFAULT_MAX_CHARS;
  if (input == null) return { text: "", photoCount: 0 };
  if (typeof input === "string") {
    const t = input.trim();
    if (!t || t === "无证据") return { text: "", photoCount: 0 };
    return { text: truncateText(maskEvidencePii(t), maxChars), photoCount: 0 };
  }
  if (typeof input === "number" || typeof input === "boolean") {
    return { text: truncateText(maskEvidencePii(String(input)), maxChars), photoCount: 0 };
  }
  if (Array.isArray(input)) {
    const parts: string[] = [];
    let photoCount = 0;
    for (const item of input) {
      const n = normalizeEvidence(item, { maxChars });
      if (n.text) parts.push(n.text);
      photoCount += n.photoCount;
    }
    return { text: truncateText(parts.join("；"), maxChars), photoCount };
  }
  if (typeof input === "object") {
    const rec = input as Record<string, unknown>;
    const rawText = asText(rec.text ?? rec.content ?? rec.description ?? "");
    const photos = rec.photos ?? rec.images;
    const photoCount = Array.isArray(photos) ? photos.length : 0;
    return { text: truncateText(maskEvidencePii(rawText), maxChars), photoCount };
  }
  return { text: "", photoCount: 0 };
}

/** 归一文本（含图片凭证数量后缀），供提示词注入面直接使用。 */
export function normalizeEvidenceText(input: unknown, opts?: NormalizeEvidenceOptions): string {
  const n = normalizeEvidence(input, opts);
  const suffix = n.photoCount > 0 ? `（图片凭证 ${n.photoCount} 张）` : "";
  return `${n.text}${suffix}`;
}
