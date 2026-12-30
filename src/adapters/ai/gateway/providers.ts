/**
 * Gateway provider 表——单一来源（ADR-0005）。
 *
 * - 每行声明：OpenAI 兼容 chat completions endpoint / key / model / 支持任务 /
 *   每任务排序号 / 最小间隔 / 429 冷却 / 任务专属参数。
 * - 无 key 的行自动跳过（.env 补 key 即扩容，零代码改动）。
 * - 排序号：小 = 该任务首选；顺序降级（2xx 赢，429/5xx 换下一家）。
 */

export type GatewayTask =
  | "chat"
  | "voice-intent"
  | "cluster"
  | "decompose"
  | "diagnose"
  | "judge"
  | "classify";

export interface ProviderEntry {
  name: string;
  endpoint: string;
  apiKey: string;
  model: string;
  /** 该 provider 支持的任务（不声明即不参与路由）。 */
  tasks: GatewayTask[];
  /** 每任务优先级序号（小 = 优先）。 */
  ordering: Partial<Record<GatewayTask, number>>;
  /** per-provider 最小请求间隔（串行化后仍守此间隔）。 */
  minGapMs: number;
  /** 429 连续失败后的冷却期；冷却中跳过本轮。 */
  cooldownMs: number;
  /** 任务专属 body 参数（如智谱 hybrid-thinking 禁用）。 */
  extraBody?: Record<string, unknown>;
  /** 是否支持在首条消息上透传 cache_control 静态前缀缓存标记（第 4 刀；未声明者完全不加，不影响原链）。 */
  supportsPromptCache?: boolean;
  /**
   * 是否支持原生结构化输出参数 response_format: {type:"json_object"}（全站重整第 4A 批，
   * OpenAI 兼容端点通用；Gemini 同走 OpenAI 兼容端点故适用）。缺省视为支持；
   * 显式 false 的行（免费小模型）由引擎在 400 时安全降级为无该参数重试。
   */
  supportsJsonMode?: boolean;
}

/**
 * 表内容惰性求值（每次调用读真实 env）：避免模块顶层快照固化 key，
 * 保证测试可注入 env 与开发热重载生效。
 */
export function allProviders(): ProviderEntry[] {
  const env = process.env;
  return [
    {
      name: "gemini",
      endpoint:
        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      apiKey: env.GEMINI_API_KEY ?? "",
      model: env.GEMINI_MODEL ?? "gemini-2.5-flash",
      tasks: ["chat", "voice-intent", "cluster", "diagnose", "judge", "classify"],
      ordering: {
        chat: 0,
        "voice-intent": 1,
        cluster: 1,
        diagnose: 1,
        judge: 0,
        classify: 1,
      },
      minGapMs: 900,
      cooldownMs: 30_000,
    },
    {
      // decompose 专用 lite 行（2026-09-06 实测：严格 JSON 任务 lite 系 > flash 系；
      // flash（gemini 行）留给 judge 仲裁等低频高复杂度任务）。
      // 3A：classify（分类/技能预审）第一顺位——本机实测 lite 约 0.9s 最快。
      name: "gemini-lite",
      endpoint:
        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      apiKey: env.GEMINI_API_KEY ?? "",
      model: env.GEMINI_LITE_MODEL ?? "gemini-2.5-flash-lite",
      tasks: ["decompose", "classify", "cluster", "voice-intent"],
      ordering: { decompose: 1, classify: 0, cluster: 2, "voice-intent": 2 },
      minGapMs: 900,
      cooldownMs: 30_000,
    },
    {
      // 3A 高推理行：与 gemini 主行同 Key 并行入队（chat/judge 第二顺位接力，
      // 主行超时/报错即在同请求内切到本行）。模型可用 GEMINI_HEAVY_MODEL 覆盖。
      name: "gemini-heavy",
      endpoint:
        "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      apiKey: env.GEMINI_API_KEY ?? "",
      model: env.GEMINI_HEAVY_MODEL ?? "gemini-3.5-flash",
      tasks: ["chat", "judge"],
      ordering: { chat: 0, judge: 0 },
      minGapMs: 900,
      cooldownMs: 30_000,
    },
    {
      name: "zhipu",
      endpoint: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
      apiKey: env.ZHIPU_API_KEY ?? "",
      model: env.ZHIPU_MODEL ?? "glm-4.7-flash",
      tasks: ["chat", "voice-intent", "cluster", "decompose", "diagnose", "judge", "classify"],
      ordering: {
        chat: 1,
        "voice-intent": 0,
        cluster: 0,
        decompose: 0,
        diagnose: 0,
        judge: 1,
        classify: 2,
      },
      minGapMs: 900,
      cooldownMs: 15_000,
      // GLM-4.7-Flash hybrid thinking：禁用后最终答案直接落 content，
      // 非流式回复不回空 content（结构化提取 JSON 稳定关键）。
      extraBody: { thinking: { type: "disabled" } },
    },
    {
      name: "qwen",
      endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
      apiKey: env.DASHSCOPE_API_KEY ?? "",
      model: env.QWEN_MODEL ?? "qwen3-30b-a3b-instruct-2507",
      tasks: ["chat"],
      ordering: { chat: 2 },
      minGapMs: 900,
      cooldownMs: 15_000,
      supportsPromptCache: true,
    },
    // ── 主模型扩展（任务隔离：仅 chat，避免污染 voice-intent 等小模型链路） ──
    {
      name: "deepseek",
      endpoint: `${(env.DEEPSEEK_BASE_URL ?? "https://api.deepseek.com/v1").replace(/\/+$/, "")}/chat/completions`,
      apiKey: env.DEEPSEEK_API_KEY ?? "",
      model: env.DEEPSEEK_MODEL ?? env.DEEPSEEK_CHAT_MODEL ?? "deepseek-chat",
      tasks: ["chat"],
      ordering: { chat: 4 },
      minGapMs: 900,
      cooldownMs: 15_000,
      supportsPromptCache: true,
    },
    {
      name: "kimi",
      endpoint: `${(env.KIMI_BASE_URL ?? env.MOONSHOT_BASE_URL ?? "https://api.moonshot.cn/v1").replace(/\/+$/, "")}/chat/completions`,
      apiKey: env.KIMI_API_KEY ?? env.MOONSHOT_API_KEY ?? "",
      model: env.KIMI_MODEL ?? env.MOONSHOT_MODEL ?? "kimi-k2-0905",
      tasks: ["chat"],
      ordering: { chat: 5 },
      minGapMs: 900,
      cooldownMs: 15_000,
    },
    // ── OpenRouter 免费三行（2026-09-07 实测打榜：cohere 北极星 mini 1078ms 3/3、
    // nemotron-nano 推理版 1639ms 3/3、lfm-2.6b 2013ms 3/3；gemma-4 系当时全 429。
    // 三行独立 name → 独立配额 pacing/429 冷却池，round-robin 轮流首发 + fallback 环绕。
    // 同 ordering 99：插入序即环内序（快→慢），保底 tier 不变。）
    {
      name: "openrouter-cohere",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      apiKey: env.OPENROUTER_API_KEY ?? "",
      // OPENROUTER_MODEL 显式覆盖时仍尊重（向后兼容），缺省为打榜第一。
      model: env.OPENROUTER_MODEL ?? "cohere/north-mini-code:free",
      tasks: ["chat", "voice-intent", "cluster", "decompose", "diagnose", "judge", "classify"],
      ordering: {
        chat: 99,
        "voice-intent": 99,
        cluster: 99,
        decompose: 99,
        diagnose: 99,
        judge: 99,
        classify: 99,
      },
      minGapMs: 900,
      cooldownMs: 30_000,
    },
    {
      name: "openrouter-nemotron",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      apiKey: env.OPENROUTER_API_KEY ?? "",
      model: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
      tasks: ["chat", "voice-intent", "cluster", "decompose", "diagnose", "judge", "classify"],
      ordering: {
        chat: 99,
        "voice-intent": 99,
        cluster: 99,
        decompose: 99,
        diagnose: 99,
        judge: 99,
        classify: 99,
      },
      minGapMs: 900,
      cooldownMs: 30_000,
    },
    {
      // 全站重整第 4A 批：免费 2.6B 小模型移出 judge/chat 等推理链，仅保留低风险轻分类（classify）。
      name: "openrouter-lfm",
      endpoint: "https://openrouter.ai/api/v1/chat/completions",
      apiKey: env.OPENROUTER_API_KEY ?? "",
      model: "liquid/lfm-2.5-2.6b:free",
      tasks: ["classify"],
      ordering: { classify: 99 },
      minGapMs: 900,
      cooldownMs: 30_000,
      supportsJsonMode: false,
    },
  ];
}

/** 判定 key 为有效（非空、非 placeholder/示例占位、非纯空白）。 */
export function isValidKey(v?: string): boolean {
  return !!v && !v.includes("placeholder") && !v.includes("your_") && v.trim() !== ""
}

/** 某任务激活的 provider 链（有有效 key + 支持该任务，按排序号升序）。 */
export function activeProviders(task: GatewayTask): ProviderEntry[] {
  return allProviders()
    .filter(
      (p) => isValidKey(p.apiKey) && p.tasks.includes(task) && p.ordering[task] !== undefined
    )
    .sort((a, b) => (a.ordering[task] ?? 99) - (b.ordering[task] ?? 99));
}

/** provider 是否带任务专属参数（构建请求 body 用）。 */
export function extraBodyFor(name: string): Record<string, unknown> {
  return allProviders().find((p) => p.name === name)?.extraBody ?? {};
}

export const CHAT_TEMPERATURE = 0.4;
export const JSON_TEMPERATURE = 0.1;

// ── 快慢双脑：纯本地规则复杂度判定（0 额外模型调用，第 4 刀）──

export type ChatComplexity = "lite" | "heavy";
export type ProviderTier = "lite" | "standard" | "heavy";

const HEAVY_KEYWORDS = [
  "医疗", "诊断", "用药", "手术", "疾病", "抑郁", "自杀",
  "纠纷", "争议", "仲裁", "赔付", "律师", "法律", "合同条款", "违约", "报警",
  "禁忌", "过敏",
  "便宜点", "砍价", "讨价", "议价", "降价", "打折", "少收", "优惠", "免单",
] as const;
const MULTI_CONDITION_CONNECTORS = ["而且", "并且", "同时", "以及", "另外", "还要", "还有", "再就是"] as const;

/** 复杂度判定：长段/医疗合规/纠纷议价/多条件复合 → heavy；其余短问答/确认/改时间地点 → lite。 */
export function classifyChatComplexity(text: string | null | undefined): ChatComplexity {
  const t = (text ?? "").trim();
  if (!t) return "lite";
  if (HEAVY_KEYWORDS.some((k) => t.includes(k))) return "heavy";
  if (t.length > 160) return "heavy";
  const connectors = MULTI_CONDITION_CONNECTORS.reduce((n, c) => n + (t.split(c).length - 1), 0);
  if (connectors >= 3) return "heavy";
  return "lite";
}

/** 由行名/模型名粗分档位（lite 系极速小模型 ↔ heavy 系重脑行）；按连字符分词精确匹配，防 "gemini" 含 "mini" 之类误判。 */
export function providerTier(entry: Pick<ProviderEntry, "name" | "model">): ProviderTier {
  const tokens = `${entry.name} ${entry.model}`.toLowerCase().split(/[^a-z0-9\u4e00-\u9fa5]+/).filter(Boolean);
  if (tokens.some((t) => t === "heavy" || t === "max" || t === "pro" || t === "ultra")) return "heavy";
  if (tokens.some((t) => t === "lite" || t === "mini" || t === "nano" || t === "small")) return "lite";
  return "standard";
}

/**
 * 按复杂度稳定重排 chat 链（同档内保持原 ordering 序）：
 * lite 优先极速小模型档；heavy 优先重脑档。未命中档位时原序兜底，绝不丢供应商。
 */
export function orderChatProviders(chain: ProviderEntry[], complexity: ChatComplexity): ProviderEntry[] {
  const rank = (tier: ProviderTier): number => {
    if (complexity === "lite") return tier === "lite" ? 0 : tier === "standard" ? 1 : 2;
    return tier === "heavy" ? 0 : tier === "standard" ? 1 : 2;
  };
  return chain
    .map((entry, idx) => ({ entry, idx, rank: rank(providerTier(entry)) }))
    .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
    .map((x) => x.entry);
}
