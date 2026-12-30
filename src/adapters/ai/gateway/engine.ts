/**
 * Gateway 引擎（ADR-0005）：流式对话与非流式 JSON 两条执行链。
 *
 * - 路由：activeProviders(task) 顺序降级（2xx 赢；429/5xx 换下一家）。
 * - 分摊：completeText 按任务轮换首选起点（round-robin），fallback 沿 ordering
 *   环绕——火力分散到各独立配额池，避免固定排序把第一家吃空（2026-09-06 实证）。
 * - 配额：guardedFetchFor per-provider 串行 + 间隔 + 429 冷却（冷却中跳过）。
 * - 缓存：chat 流式 SSE / voice-intent JSON 均按最后一条 user 消息缓存，
 *   同文本零上游开销。
 */

import { cacheKey, guardedFetchFor, isCooling, llmCache, markFail } from "@/adapters/ai/chat/llmGuard";
import { scrubPiiForModel } from "@/base/risk/pii-scrub";
import { extractJsonValue } from "@/base/ai/json-extract";
import {
  activeProviders,
  CHAT_TEMPERATURE,
  classifyChatComplexity,
  extraBodyFor,
  JSON_TEMPERATURE,
  orderChatProviders,
  type GatewayTask,
  type ProviderEntry,
} from "./providers";

/**
 * 3A 健康度记分（N 模型排队轮询）：per-provider 延迟 EWMA + 连续失败计数。
 * - orderByHealth：稳定排序，eq 分数组合 = 连续失败×10万 + EWMA 延迟(ms)，
 *   无记录者为 0（冷启动不改变原 ordering 队列）；
 * - 连续失败达 3 次追加一次 markFail 触发 llmGuard 冷却窗（与 429 冷却叠加）；
 * - 自家预算 abort（!res 分支）在本层只记健康分、不额外 markFail——
 *   llmGuard 既有「abort 不计健康分」不变量保持（见 upstream 注释）。
 */
interface ProviderHealth {
  ewmaMs: number | null;
  consecutiveFails: number;
  successes: number;
  failures: number;
}

const healthMap = new Map<string, ProviderHealth>();

function healthOf(name: string): ProviderHealth {
  let h = healthMap.get(name);
  if (!h) {
    h = { ewmaMs: null, consecutiveFails: 0, successes: 0, failures: 0 };
    healthMap.set(name, h);
  }
  return h;
}

function recordSuccess(name: string, ms: number): void {
  const h = healthOf(name);
  h.ewmaMs = h.ewmaMs == null ? ms : h.ewmaMs * 0.7 + ms * 0.3;
  h.consecutiveFails = 0;
  h.successes += 1;
}

function recordFailure(name: string, cooldownMs: number): void {
  const h = healthOf(name);
  h.failures += 1;
  h.consecutiveFails += 1;
  if (h.consecutiveFails === 3) {
    markFail(name, cooldownMs);
  }
}

function healthScore(name: string): number {
  const h = healthMap.get(name);
  if (!h) return 0;
  return h.consecutiveFails * 100_000 + (h.ewmaMs ?? 0);
}

function orderByHealth(chain: ProviderEntry[]): ProviderEntry[] {
  if (chain.length < 2) return chain;
  return [...chain].sort((a, b) => healthScore(a.name) - healthScore(b.name));
}

/** 健康度快照（观测/考卷用)：按 provider 名排序返回副本。 */
export function getProviderHealth(): Array<{
  name: string;
  ewmaMs: number | null;
  consecutiveFails: number;
  successes: number;
  failures: number;
}> {
  return [...healthMap.entries()]
    .map(([name, h]) => ({ name, ...h }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** 测试隔离：清空健康记分（不触碰 llmGuard 冷却态，调用方另行 markOk）。 */
export function __resetProviderHealthForTest(): void {
  healthMap.clear();
}

export interface ChatOutcome {
  status: number;
  /** 缓存命中时直接回放整段 SSE；否则为 undefined（走 stream）。 */
  sse?: string;
  stream?: ReadableStream;
  provider?: string;
  error?: string;
}

interface UpstreamOverrides {
  temperature?: number;
  maxTokens?: number;
  /** 结构化调用请求原生 JSON 输出协议（response_format json_object）；不支持的供应商 400 后安全降级。 */
  jsonMode?: boolean;
}

/** 入模前统一脱敏（宪法 #8）：字符串与文本部件过 scrubPiiForModel，图片等非文本部件原样（仅文本入参）。 */
function scrubMessages(messages: unknown[]): unknown[] {
  return messages.map((m) => {
    if (typeof m === "string") return scrubPiiForModel(m);
    if (!m || typeof m !== "object") return m;
    const msg = m as Record<string, unknown>;
    if (typeof msg.content === "string") return { ...msg, content: scrubPiiForModel(msg.content) };
    if (Array.isArray(msg.content)) {
      return {
        ...msg,
        content: msg.content.map((part) => {
          if (typeof part === "string") return scrubPiiForModel(part);
          if (!part || typeof part !== "object") return part;
          const p = part as Record<string, unknown>;
          const next = { ...p };
          if (typeof p.text === "string") next.text = scrubPiiForModel(p.text);
          if (typeof p.content === "string") next.content = scrubPiiForModel(p.content);
          return next;
        }),
      };
    }
    return m;
  });
}

/** 从消息数组提取最后一条 user 文本（复杂度判定用，0 模型调用）。 */
function lastUserText(messages: unknown[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i] as { role?: string; content?: unknown } | null;
    if (!m || m.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) {
      return m.content
        .map((part) => {
          if (typeof part === "string") return part;
          const p = part as { text?: unknown } | null;
          return typeof p?.text === "string" ? p.text : "";
        })
        .join("");
    }
    return "";
  }
  return "";
}

/**
 * 静态前缀缓存标记（第 4 刀）：只给首条消息的文本部件加 cache_control ephemeral，
 * 让支持方把静态系统前缀走提示缓存折扣；不改文本内容与顺序。已是数组部件时给首个文本部件打标。
 */
export function applyPromptCacheControl(messages: unknown[]): unknown[] {
  if (!Array.isArray(messages) || messages.length === 0) return messages;
  const first = messages[0] as Record<string, unknown> | null;
  if (!first || typeof first !== "object") return messages;
  const marked = { ...first };
  if (typeof marked.content === "string") {
    marked.content = [{ type: "text", text: marked.content, cache_control: { type: "ephemeral" } }];
  } else if (Array.isArray(marked.content)) {
    marked.content = marked.content.map((part, idx) => {
      if (idx !== 0 || !part || typeof part !== "object") return part;
      const p = part as Record<string, unknown>;
      if (typeof p.text !== "string" && p.type !== "text") return part;
      return { ...p, cache_control: { type: "ephemeral" } };
    });
  } else {
    return messages;
  }
  return [marked, ...messages.slice(1)];
}

function jsonBody(
  p: ProviderEntry,
  task: GatewayTask,
  messages: unknown[],
  overrides?: UpstreamOverrides
) {
  return JSON.stringify({
    model: p.model,
    messages: p.supportsPromptCache ? applyPromptCacheControl(messages) : messages,
    temperature:
      overrides?.temperature ?? (task === "chat" ? CHAT_TEMPERATURE : JSON_TEMPERATURE),
    ...(overrides?.maxTokens ? { max_tokens: overrides.maxTokens } : {}),
    // 全站重整第 4A 批：结构化链路原生 JSON 协议。全部供应商同走 OpenAI 兼容端点
    // （含 Gemini 经其 OpenAI 兼容接口，等价于原生 responseMimeType=application/json）；
    // supportsJsonMode=false 的行不发该参数，上游 400 由 upstreamWithJsonFallback 降级重试。
    ...(overrides?.jsonMode && p.supportsJsonMode !== false
      ? { response_format: { type: "json_object" } }
      : {}),
    stream: task === "chat",
    ...extraBodyFor(p.name),
  });
}

async function upstream(
  p: ProviderEntry,
  task: GatewayTask,
  messages: unknown[],
  timeoutMs?: number,
  overrides?: UpstreamOverrides
): Promise<Response | null> {
  try {
    return await guardedFetchFor(
      p.name,
      p.minGapMs,
      p.cooldownMs,
      p.endpoint,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${p.apiKey}`,
          "Content-Type": "application/json",
        },
        body: jsonBody(p, task, messages, overrides),
        ...(timeoutMs ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
      }
    );
  } catch (err) {
    // 自家超时熔断（AbortError）不计入 provider 健康分：这是预算决策，
    // 不是上游故障；计入会把慢池直接打进 30s 冷却，连锁清空整条链
    //（2026-09-07 实证：#04 起 0ms 全灭）。真网络故障（拒绝/断连）仍计分。
    if (err instanceof DOMException && err.name === "AbortError") return null;
    markFail(p.name, p.cooldownMs);
    return null;
  }
}

/**
 * JSON 模式安全降级：上游因 response_format 参数回 400 时，同供应商去掉该参数重试一次
 * （适配器不支持时绝不整链失败）；其余状态/网络错误原样交调用方降级链处理。
 */
async function upstreamWithJsonFallback(
  p: ProviderEntry,
  task: GatewayTask,
  messages: unknown[],
  timeoutMs?: number,
  overrides?: UpstreamOverrides,
): Promise<Response | null> {
  const res = await upstream(p, task, messages, timeoutMs, overrides);
  if (overrides?.jsonMode && res && !res.ok && res.status === 400) {
    await res.text().catch(() => "");
    const retry = await upstream(p, task, messages, timeoutMs, { ...overrides, jsonMode: false });
    if (retry) return retry;
    return null;
  }
  return res;
}

/** 流式对话：缓存命中回放 SSE；否则管道上游流并侧录缓存。 */
export async function streamChat(messages: unknown[]): Promise<ChatOutcome> {
  const safeMessages = scrubMessages(messages);
  const key = taskKey("chat", safeMessages);
  const cached = key ? llmCache.get(key) : null;
  if (cached) {
    return { status: 200, sse: cached, provider: "cache" };
  }

  // 快慢双脑：本地规则判定复杂度后重排链（lite 优先极速档、heavy 优先重脑档）
  const complexity = classifyChatComplexity(lastUserText(safeMessages));
  const chain = orderChatProviders(
    orderByHealth(activeProviders("chat").filter((p) => !isCooling(p.name))),
    complexity,
  );
  let lastDetail = "no providers";
  for (const provider of chain) {
    const upstreamRes = await upstream(provider, "chat", safeMessages);
    if (!upstreamRes) {
      lastDetail = `${provider.name}: network error`;
      continue;
    }
    if (!upstreamRes.ok) {
      const text = await upstreamRes.text().catch(() => "");
      lastDetail = `${provider.name} ${upstreamRes.status}: ${text.slice(0, 300)}`;
      continue;
    }
    if (!upstreamRes.body) {
      lastDetail = `${provider.name}: no stream body`;
      continue;
    }
    const [passthrough, collector] = upstreamRes.body.tee();
    if (key) {
      void (async () => {
        const reader = collector.getReader();
        const decoder = new TextDecoder();
        let sse = "";
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            sse += decoder.decode(value, { stream: true });
          }
          sse += decoder.decode();
          llmCache.set(key, sse);
        } catch {
          /* partial/cancelled stream: skip caching, passthrough already served */
        }
      })();
    }
    return { status: 200, stream: passthrough, provider: provider.name };
  }
  return { status: 503, error: lastDetail, provider: undefined };
}

export interface JsonOutcome {
  status: number;
  json: unknown | null;
  provider?: string;
  /** 命中上游真实模型 ID（4A：供调用方如实标注，禁止虚标）。 */
  model?: string;
  error?: string;
}

/** 非流式结构化 JSON：顺序降级 + 缓存命中直返。 */
export async function jsonChat(messages: unknown[]): Promise<JsonOutcome> {
  const safeMessages = scrubMessages(messages);
  const key = taskKey("voice-intent", safeMessages);
  const cached = key ? llmCache.get(key) : null;
  if (cached) {
    try {
      return { status: 200, json: JSON.parse(cached), provider: "cache" };
    } catch {
      /* stale non-JSON cache entry: fall through to upstream */
    }
  }

  const chain = orderByHealth(activeProviders("voice-intent").filter((p) => !isCooling(p.name)));
  let lastDetail = "no providers";
  for (const provider of chain) {
    const upstreamRes = await upstreamWithJsonFallback(provider, "voice-intent", safeMessages, undefined, { jsonMode: true });
    if (!upstreamRes) {
      lastDetail = `${provider.name}: network error`;
      continue;
    }
    if (!upstreamRes.ok) {
      const text = await upstreamRes.text().catch(() => "");
      lastDetail = `${provider.name} ${upstreamRes.status}: ${text.slice(0, 200)}`;
      continue;
    }
    let content = "";
    try {
      const data = (await upstreamRes.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      content = data.choices?.[0]?.message?.content ?? "";
    } catch (err) {
      lastDetail = `${provider.name}: bad body ${err instanceof Error ? err.message : err}`;
      continue;
    }
    const parsed = extractJsonValue(content);
    if (parsed === null) {
      lastDetail = `${provider.name}: non-JSON reply`;
      continue;
    }
    if (key) llmCache.set(key, content);
    return { status: 200, json: parsed, provider: provider.name, model: provider.model };
  }
  return { status: 503, json: null, error: lastDetail };
}

/** 任务前缀隔离缓存 key：chat 存 SSE、voice-intent 存 JSON，互不串味。 */
function taskKey(task: GatewayTask, messages: unknown[]): string {
  const raw = cacheKey(messages as Array<{ role?: string; content?: unknown }>);
  return raw ? `${task}:${raw}` : "";
}

export interface TextCompletionOptions {
  task: GatewayTask;
  messages: unknown[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  /** 结构化输出调用：请求原生 JSON 协议（response_format json_object，不支持时安全降级）。 */
  jsonMode?: boolean;
}

/** Round-robin 游标（按任务）：轮换每次调用的首选起点，fallback 沿 ordering 环绕。 */
const rrCursor = new Map<GatewayTask, number>();

function rotateStart(chain: ProviderEntry[], task: GatewayTask): ProviderEntry[] {
  if (chain.length < 2) return chain;
  const next = (rrCursor.get(task) ?? 0) % chain.length;
  rrCursor.set(task, next + 1);
  return [...chain.slice(next), ...chain.slice(0, next)];
}

export interface TextOutcome {
  ok: boolean;
  content: string;
  /** 命中 provider 名；全灭（含缓存外的 mock 兜底决策点）为 undefined。 */
  provider?: string;
  /** 命中上游真实模型 ID（4A：供调用方如实标注，禁止虚标）。 */
  model?: string;
  detail?: string;
  /** 命中上游的本跳耗时（健康记分同源）。 */
  latencyMs?: number;
}

/**
 * 非流式文本补全（cluster/decompose/diagnose 共用，ADR-0005）：走
 * per-task provider 链 + per-provider 配额 + 超时，返回 content 原文，
 * 解析/兜底由调用方业务层决定。不做缓存——fire-and-forget 重复率低，
 * 避免缓存命中的 source 语义歧义。
 */
/**
 * 逐次超时动态扣减（2026-09-07 实证：单次尝试拿满总预算会让 stall 的
 * 首发独吞 8s，链条一次没走就 TIMEOUT）。每家分 min(剩余, 4000)，
 * 剩余不足 1500 直接停：8s 内保底走 2 家；4s 内合法慢响应不受影响，
 * 更慢的合法响应让给 fallback（仍成功，只是换人）。
 */
const PER_ATTEMPT_MS = 4000;
const MIN_REMAIN_MS = 1500;

export async function completeText(
  opts: TextCompletionOptions
): Promise<TextOutcome> {
  const budget = opts.timeoutMs ?? 8000;
  const deadline = Date.now() + budget;
  const chain = rotateStart(
    orderByHealth(activeProviders(opts.task).filter((p) => !isCooling(p.name))),
    opts.task
  );
  let lastDetail = "no providers";
  let lastProvider: string | undefined;
  const safeMessages = scrubMessages(opts.messages);
  for (const provider of chain) {
    lastProvider = provider.name;
    const remain = deadline - Date.now();
    if (remain < MIN_REMAIN_MS) {
      lastDetail = `${provider.name}: budget exhausted before attempt`;
      break;
    }
    const attemptStart = Date.now();
    const res = await upstreamWithJsonFallback(
      provider,
      opts.task,
      safeMessages,
      Math.min(remain, (opts.timeoutMs ?? 8000) >= 20_000 ? 10_000 : PER_ATTEMPT_MS),
      { temperature: opts.temperature, maxTokens: opts.maxTokens, jsonMode: opts.jsonMode }
    );
    if (!res) {
      recordFailure(provider.name, provider.cooldownMs);
      lastDetail = `${provider.name}: network error`;
      continue;
    }
    if (!res.ok) {
      recordFailure(provider.name, provider.cooldownMs);
      const text = await res.text().catch(() => "");
      lastDetail = `${provider.name} ${res.status}: ${text.slice(0, 200)}`;
      continue;
    }
    let content = "";
    try {
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      content = data.choices?.[0]?.message?.content ?? "";
    } catch (err) {
      recordFailure(provider.name, provider.cooldownMs);
      lastDetail = `${provider.name}: bad body ${err instanceof Error ? err.message : err}`;
      continue;
    }
    if (!content) {
      recordFailure(provider.name, provider.cooldownMs);
      lastDetail = `${provider.name}: empty content`;
      continue;
    }
    const latencyMs = Date.now() - attemptStart;
    recordSuccess(provider.name, latencyMs);
    return { ok: true, content, provider: provider.name, model: provider.model, latencyMs };
  }
  return { ok: false, content: "", provider: lastProvider, detail: lastDetail };
}