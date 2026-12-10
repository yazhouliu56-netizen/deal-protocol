/**
 * 统一 LLM 入口（3A Task2 收口）：唯一实现委托 adapters/ai/gateway 网关排队链。
 *
 * 历史三套入口（本文件直连 Gemini / llm-adapter 直连 / gateway）已合一：
 * 所有任务（classify/chat/judge/cluster/…）走 completeText 的 N 模型优先排队
 * + 熔断轮询；本文件只保留 (systemPrompt, userPrompt) 的兼容签名层。
 * 全链不可用时抛错，交由既有调用方规则兜底（planner 重试、classifier 降级等）。
 */
import { completeText, type TextOutcome } from "@/adapters/ai/gateway/engine";
import type { GatewayTask } from "@/adapters/ai/gateway/providers";

export interface CallLLMOptions {
  temperature?: number;
  /** 网关任务档（缺省 chat）；分类走 classify、仲裁走 judge 由调用方显式声明。 */
  task?: GatewayTask;
  timeoutMs?: number;
  maxTokens?: number;
}

async function gatewayText(
  systemPrompt: string,
  userPrompt: string,
  options?: CallLLMOptions,
): Promise<TextOutcome> {
  return completeText({
    task: options?.task ?? "chat",
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    temperature: options?.temperature ?? 0.3,
    maxTokens: options?.maxTokens ?? 8192,
    timeoutMs: options?.timeoutMs ?? 30_000,
  });
}

export async function callLLM(
  systemPrompt: string,
  userPrompt: string,
  options?: CallLLMOptions,
): Promise<string> {
  const outcome = await gatewayText(systemPrompt, userPrompt, options);
  if (!outcome.ok) {
    throw new Error(`LLM gateway unavailable: ${outcome.detail ?? "no providers"}`);
  }
  return outcome.content;
}

export async function callLLMJson<T>(
  systemPrompt: string,
  userPrompt: string,
  options?: CallLLMOptions,
): Promise<T> {
  const outcome = await gatewayText(systemPrompt, userPrompt, options);
  if (!outcome.ok) {
    throw new Error(`LLM gateway unavailable: ${outcome.detail ?? "no providers"}`);
  }
  return JSON.parse(outcome.content) as T;
}
