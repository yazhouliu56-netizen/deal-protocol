/**
 * 批19C 统一视觉路由（消除三处硬连 Gemini）：按环境变量选国内优先或海外视觉模型，
 * 调用仍走各端点既有降级与健康日志口径。本模块只决定端点/模型/密钥来源，不发请求。
 *
 * 环境变量（不显露给终端用户）：
 * - VISION_PROVIDER=auto|qwen_vl|glm_4v|gemini（默认 auto：有国产视觉 key 优先国产，否则 Gemini）
 * - DASHSCOPE_API_KEY（通义视觉）/ ZHIPU_API_KEY（智谱视觉）/ GEMINI_API_KEY（海外兜底）
 */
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
