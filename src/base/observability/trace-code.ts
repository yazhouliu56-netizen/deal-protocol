/**
 * 全链路无 PII 短追踪码（第 5 刀）：REF-XXXXXXXX（8 位大写无歧义字符，避开 0/O/1/I/L/U）。
 * - 短码仅由随机字符生成，不编码任何用户信息；
 * - 上报载荷严格剥离：只保留短码、去参路由路径、Next digest、安全错误分类名与来源枚举，
 *   严禁保存姓名/手机/身份证/门牌/聊天正文/error.message 原文；
 * - 本文件无 IO、无框架依赖（base 纯核），上报 fetch 由调用方（客户端组件）执行。
 */

/** 无歧义字符表：数字 2-9 + 大写字母（已剔除易混淆的 0、1、I、L、O、U）。 */
export const TRACE_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";

const TRACE_CODE_RE = /^REF-[2-9A-HJ-KM-NP-TV-Z]{8}$/;

function randomIndex(maxExclusive: number): number {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.getRandomValues === "function") {
    const buf = new Uint32Array(1);
    c.getRandomValues(buf);
    return buf[0] % maxExclusive;
  }
  return Math.floor(Math.random() * maxExclusive);
}

/** 生成新短码：REF- + 8 位无歧义大写字符。 */
export function generateTraceCode(): string {
  let body = "";
  for (let i = 0; i < 8; i++) {
    body += TRACE_CODE_ALPHABET[randomIndex(TRACE_CODE_ALPHABET.length)];
  }
  return `REF-${body}`;
}

/** 校验是否为合法短码（大小写敏感的规范形态；不做大小写放行，防误录检索不到）。 */
export function isValidTraceCode(v: unknown): v is string {
  return typeof v === "string" && TRACE_CODE_RE.test(v);
}

/** 从查询串值/完整 URL 中提取并校验 ref（admin 检索入参收口）。 */
export function parseTraceRefParam(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (isValidTraceCode(t)) return t;
  try {
    const u = new URL(t);
    const ref = u.searchParams.get("ref");
    return ref && isValidTraceCode(ref) ? ref : null;
  } catch {
    return null;
  }
}

const SENSITIVE_SEGMENT_RE = /\d{4,}|@|1[3-9]\d{9}|[0-9a-f]{8}-[0-9a-f-]{12,}|^\d{4}-/;
const LONG_TOKEN_RE = /^[A-Za-z0-9_-]{12,}$/;

/**
 * 路由路径脱敏：去掉 query/hash（参数可能含 PII），长标识/长数字串段替换为 :id，
 * 只保留层级结构便于后台分类排查；整体截断至 120 字。
 */
export function sanitizeRoutePath(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "/";
  let p = raw.split(/[?#]/)[0];
  try {
    p = decodeURIComponent(p);
  } catch {
    /* 保持原始形态继续清洗 */
  }
  const segments = p
    .split("/")
    .filter((s) => s.length > 0)
    .map((seg) => {
      if (SENSITIVE_SEGMENT_RE.test(seg)) return ":id";
      if (LONG_TOKEN_RE.test(seg) && /\d/.test(seg) && /[a-zA-Z]/.test(seg)) return ":id";
      return seg.slice(0, 32);
    });
  const out = `/${segments.join("/")}`.slice(0, 120);
  return out || "/";
}

const ALLOWED_ERROR_NAMES = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "AggregateError",
  "ChunkLoadError",
]);

/**
 * 安全错误分类名：白名单类名直用；其余仅放行「纯类名形态」短名（字母开头、≤40 字、无敏感数字串），
 * 一律不保留 message 原文。无法判定回 "UnknownError"。
 */
export function classifyErrorName(raw: unknown): string {
  const name =
    raw && typeof raw === "object" && "name" in (raw as Record<string, unknown>)
      ? String((raw as Record<string, unknown>).name ?? "")
      : typeof raw === "string"
        ? raw
        : "";
  if (ALLOWED_ERROR_NAMES.has(name)) return name;
  if (/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(name) && !/\d{4,}/.test(name)) return name;
  return "UnknownError";
}

/** Next digest 校验：仅放行短标识形态（字母数字与 -_，4~64 字）。 */
export function sanitizeDigest(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.trim();
  return /^[A-Za-z0-9_-]{4,64}$/.test(t) ? t : null;
}

/** chunk/模块工厂/缓存类错误特征（旧资源版本与 SW 脏缓存的典型形态）。 */
const CACHE_CHUNK_ERROR_RE =
  /ChunkLoadError|Loading chunk|dynamically imported module|module factory is not available|Failed to fetch dynamically|service.?worker|cache/i;

/** 判断错误是否属缓存/分片类（决定错误页提示口径与一键清缓存引导；只看类名+原文形态，不外发）。 */
export function isCacheOrChunkError(input: { name?: string | null; message?: string | null }): boolean {
  if (input.name === "ChunkLoadError") return true;
  return CACHE_CHUNK_ERROR_RE.test(`${input.name ?? ""} ${input.message ?? ""}`);
}

/** 一键清缓存防死循环标记键（sessionStorage，同一会话只自动引导一次清理）。 */
export const CACHE_CLEAR_RELOAD_GUARD_KEY = "oto:cache-clear-reload";

export type ClientErrorSource = "root" | "admin" | "global";

export interface SanitizedClientError {
  ref: string;
  route: string;
  digest: string | null;
  /** 安全错误分类名（类名形态，绝非 message 原文）。 */
  kind: string;
  source: ClientErrorSource;
}

function sanitizeSource(raw: unknown): ClientErrorSource {
  return raw === "admin" || raw === "global" ? raw : "root";
}

/**
 * 客户端上报入参收口：只接受白名单字段（ref/route/digest/kind|errorName/source），
 * 其余一切字段（姓名/手机/message/正文等）直接丢弃；ref 不合法返回 null。
 */
export function sanitizeClientErrorInput(body: unknown): SanitizedClientError | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (!isValidTraceCode(b.ref)) return null;
  const kindRaw = b.kind ?? b.errorName;
  return {
    ref: b.ref,
    route: sanitizeRoutePath(b.route),
    digest: sanitizeDigest(b.digest),
    kind: classifyErrorName(typeof kindRaw === "string" ? kindRaw : { name: kindRaw }),
    source: sanitizeSource(b.source),
  };
}

/** 落 metric_events.tags 的白名单标签（键值均为短字符串，满足遥测入库约束）。 */
export function buildTraceTags(input: SanitizedClientError): Record<string, string> {
  const tags: Record<string, string> = {
    ref: input.ref,
    route: input.route,
    kind: input.kind,
    source: input.source,
  };
  if (input.digest) tags.digest = input.digest;
  return tags;
}

export interface PublicTraceRecord {
  id: string | null;
  ref: string | null;
  route: string;
  kind: string;
  source: string;
  digest: string | null;
  /** 记录时间（metric_events.created_at 原值透传）。 */
  at: string | null;
}

/**
 * 后台检索行 → 公开诊断记录：只挑白名单标签键，其余标签一律不透出（纵深防 PII）。
 */
export function toPublicTrace(row: {
  id?: unknown;
  tags?: unknown;
  created_at?: unknown;
}): PublicTraceRecord {
  const tags =
    row.tags && typeof row.tags === "object" && !Array.isArray(row.tags)
      ? (row.tags as Record<string, unknown>)
      : {};
  const str = (k: string): string | null =>
    typeof tags[k] === "string" && (tags[k] as string).trim() ? (tags[k] as string) : null;
  return {
    id: typeof row.id === "number" || typeof row.id === "string" ? String(row.id) : null,
    ref: str("ref"),
    route: str("route") ?? "/",
    kind: str("kind") ?? "UnknownError",
    source: str("source") ?? "root",
    digest: str("digest"),
    at: typeof row.created_at === "string" ? row.created_at : null,
  };
}
