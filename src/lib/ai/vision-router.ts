/**
 * 批19C 统一视觉路由（消除三处硬连 Gemini）：按环境变量选国内优先或海外视觉模型，
 * 调用仍走各端点既有降级与健康日志口径。本模块只决定端点/模型/密钥来源，不发请求。
 *
 * 环境变量（不显露给终端用户）：
 * - VISION_PROVIDER=auto|qwen_vl|glm_4v|gemini（默认 auto：有国产视觉 key 优先国产，否则 Gemini）
 * - DASHSCOPE_API_KEY（通义视觉）/ ZHIPU_API_KEY（智谱视觉）/ GEMINI_API_KEY（海外兜底）
 */
import { scrubPiiForModel } from "@/base/risk/pii-scrub";
import type { VisionCompleteArgs } from "@/base/ai/llm-port";
export type VisionProviderId = "qwen_vl" | "glm_4v" | "gemini";

export interface VisionRoute {
  provider: VisionProviderId;
  endpoint: string;
  model: string;
  apiKeyEnv: string;
  region: "cn" | "global";
  configured: boolean;
}

export function resolveVisionRoute(env: Record<string, string | undefined> = process.env as Record<string, string | undefined>): VisionRoute {
  const pick = String(env.VISION_PROVIDER ?? "auto").trim().toLowerCase();
  const has = (k: string) => typeof env[k] === "string" && env[k]!.trim().length > 0;
  const routes: Record<VisionProviderId, VisionRoute> = {
    qwen_vl: {
      provider: "qwen_vl",
      endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
      model: env.QWEN_VISION_MODEL?.trim() || "qwen-vl-max",
      apiKeyEnv: "DASHSCOPE_API_KEY",
      region: "cn",
      configured: has("DASHSCOPE_API_KEY"),
    },
    glm_4v: {
      provider: "glm_4v",
      endpoint: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
      model: env.ZHIPU_VISION_MODEL?.trim() || "glm-4v-flash",
      apiKeyEnv: "ZHIPU_API_KEY",
      region: "cn",
      configured: has("ZHIPU_API_KEY"),
    },
    gemini: {
      provider: "gemini",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
      model: env.GEMINI_VISION_MODEL?.trim() || env.GEMINI_MODEL?.trim() || "gemini-2.5-flash",
      apiKeyEnv: "GEMINI_API_KEY",
      region: "global",
      configured: has("GEMINI_API_KEY"),
    },
  };
  if (pick === "qwen_vl" || pick === "glm_4v" || pick === "gemini") return routes[pick];
  // auto：国产优先（.cn 直连），全缺时回落海外已测通链路
  if (routes.qwen_vl.configured) return routes.qwen_vl;
  if (routes.glm_4v.configured) return routes.glm_4v;
  return routes.gemini;
}

export function visionRouteHeaders(env: Record<string, string | undefined>, route: VisionRoute): Record<string, string> {
  const key = env[route.apiKeyEnv]?.trim() ?? "";
  return {
    "content-type": "application/json",
    ...(key ? { authorization: `Bearer ${key}` } : {}),
  };
}

export interface VisionCallArgs extends VisionCompleteArgs {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

export interface VisionCallResult {
  /** 模型回复文本（choices[0].message.content，已拼接分片文本形态）。 */
  content: string;
  /** 命中视觉路由真实模型 ID（供调用方如实标注）。 */
  model: string;
  provider: VisionProviderId;
}

/**
 * 统一视觉调用助手（全站重整第 4B 批）：收敛三处既有真传图入口的直连 fetch。
 * - 强制所有伴随文本（systemText/text）先经 scrubPiiForModel 脱敏后才入模；
 * - 路由与既有 resolveVisionRoute 同口径（auto：通义 VL → 智谱 GLM-4V → Gemini 兜底）；
 * - 无 Key / mock / 无图返回 null（调用方走既有降级并如实标记）；
 * - 上游非 2xx 或网络异常抛错，交调用方既有健康日志/降级口径处理，绝不静默吞成空成功。
 */
export async function callVisionModel(args: VisionCallArgs): Promise<VisionCallResult | null> {
  const images = (args.images ?? []).filter((u) => typeof u === "string" && u.length > 0);
  if (images.length === 0) return null;
  const env = args.env ?? (process.env as Record<string, string | undefined>);
  const route = resolveVisionRoute(env);
  const key = env[route.apiKeyEnv]?.trim() ?? "";
  if (!key || key === "mock") return null;

  const safeSystem = args.systemText ? scrubPiiForModel(args.systemText) : "";
  const safeText = scrubPiiForModel(args.text ?? "");
  const contentParts: Array<Record<string, unknown>> = [
    { type: "text", text: safeText },
    ...images.map((url) => ({ type: "image_url", image_url: { url } })),
  ];
  const messages: Array<Record<string, unknown>> = [
    ...(safeSystem ? [{ role: "system", content: safeSystem }] : []),
    { role: "user", content: contentParts },
  ];

  const doFetch = args.fetchImpl ?? fetch;
  const res = await doFetch(route.endpoint, {
    method: "POST",
    headers: visionRouteHeaders(env, route),
    body: JSON.stringify({
      model: route.model,
      messages,
      temperature: args.temperature ?? 0,
      max_tokens: args.maxTokens ?? 400,
    }),
    signal: AbortSignal.timeout(args.timeoutMs ?? 20_000),
  });
  if (!res.ok) throw new Error(`vision ${res.status}`);
  const data = (await res.json().catch(() => null)) as {
    choices?: Array<{ message?: { content?: unknown } }>;
  } | null;
  const raw = data?.choices?.[0]?.message?.content;
  let content = "";
  if (typeof raw === "string") content = raw;
  else if (Array.isArray(raw)) {
    content = raw
      .map((p) => (p && typeof p === "object" && "text" in p ? String((p as { text?: unknown }).text ?? "") : ""))
      .join("");
  }
  if (!content) return null;
  return { content, model: route.model, provider: route.provider };
}
