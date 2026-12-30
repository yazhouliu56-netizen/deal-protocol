/**
 * LLM 完成度端口（Microkernel 2.0 战役 2 · 六边形架构）：
 * 纯核（bi/forgery）经本端口消费 LLM 能力；实现方为
 * src/adapters/ai/gateway/engine 的 completeText，由各 AI 路由在模块装配期
 * 注入（adapters→base 单向，红线 3 守恒）。未注入时显式抛错，拒绝静默降级。
 */

/** 结构化最小契约（与 engine.TextCompletionOptions 结构兼容，双向可赋值）。 */
export interface CompleteTextArgs {
  task: string;
  messages: unknown[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  jsonMode?: boolean;
}

export type CompleteTextFn = (args: CompleteTextArgs) => Promise<unknown>;

let impl: CompleteTextFn | null = null;

export function configureLlmCompleteText(fn: (args: never) => Promise<unknown>): void {
  impl = fn as CompleteTextFn;
}

export function getLlmCompleteText(): CompleteTextFn {
  if (!impl) {
    throw new Error(
      "LLM transport not wired: route must call configureLlmCompleteText(completeText) before LLM-backed analysis",
    );
  }
  return impl;
}

/**
 * 视觉端口（全站重整第 4B 批）：纯核需要真传图时经本端口消费，装配方为
 * src/lib/ai/vision-router 的 callVisionModel（强制伴随文本脱敏后直连视觉路由）。
 * 未装配时 get 返回 null，由纯核调用方诚实标记「视觉未执行」，绝不伪造已看图。
 */
export interface VisionCompleteArgs {
  /** 伴随图片的用户文本（装配方负责脱敏）。 */
  text: string;
  systemText?: string;
  images: string[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export type VisionCompleteFn = (args: VisionCompleteArgs) => Promise<unknown>;

let visionImpl: VisionCompleteFn | null = null;

export function configureVisionCompleteText(fn: VisionCompleteFn | null): void {
  visionImpl = fn;
}

export function getVisionCompleteText(): VisionCompleteFn | null {
  return visionImpl;
}
