/**
 * 唯一权威严格 JSON 提取工具（全站重整第 4A 批）：收敛网关 parseJsonLoose、
 * llm.ts 裸 JSON.parse、contract-builder 手写围栏正则、ai-recheck 首{末}截取等多套不一致口径。
 *
 * 统一策略（严格，不做修复式猜测）：
 * 1) 剥离思考块（<think>/<thinking>）后整串 JSON.parse；
 * 2) 代码围栏内取首个能解析的值（```json ... ``` / ``` ... ```）；
 * 3) 平衡扫描截取首个完整对象/数组子串再解析（前后杂文容错，字符串/转义感知）。
 * 解析失败一律返回 null 由调用方 fail-safe，绝不返回半解析对象。
 */

export function stripThinkingBlocks(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, "");
}

function tryParse(text: string): unknown | null {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** 平衡扫描：从 start 处的 { 或 [ 起截取第一个括号平衡子串（字符串与转义感知）。 */
function balancedSlice(text: string, start: number): string | null {
  const open = text[start];
  if (open !== "{" && open !== "[") return null;
  const close = open === "{" ? "}" : "]";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** 提取首个完整 JSON 值（对象/数组/标量）；无法严格解析返回 null。 */
export function extractJsonValue(text: unknown): unknown | null {
  if (typeof text !== "string") return null;
  const cleaned = stripThinkingBlocks(text).trim();
  if (!cleaned) return null;

  const whole = tryParse(cleaned);
  if (whole !== null) return whole;

  // 代码围栏：逐个围栏尝试解析（含 json 标记与无标记）。
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi;
  let fence: RegExpExecArray | null;
  while ((fence = fenceRe.exec(cleaned)) !== null) {
    const v = tryParse(fence[1].trim());
    if (v !== null) return v;
  }

  // 前后杂文：平衡扫描首个完整对象/数组子串（逐个起点尝试，防止首个括号是杂文中的括号）。
  for (let i = 0; i < cleaned.length; i++) {
    if (cleaned[i] !== "{" && cleaned[i] !== "[") continue;
    const slice = balancedSlice(cleaned, i);
    if (!slice) continue;
    const v = tryParse(slice);
    if (v !== null) return v;
  }
  return null;
}

/** 提取 JSON 对象（非数组）；类型不符返回 null。 */
export function extractJsonObject<T = Record<string, unknown>>(text: unknown): T | null {
  const v = extractJsonValue(text);
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  return v as T;
}

/** 提取 JSON 数组；类型不符返回 null。 */
export function extractJsonArray<T = unknown>(text: unknown): T[] | null {
  const v = extractJsonValue(text);
  return Array.isArray(v) ? (v as T[]) : null;
}
