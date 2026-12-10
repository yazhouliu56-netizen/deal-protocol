// LLM 适配器 — 统一网关委托层（3A Task2 收口）：
// 历史直连 Gemini 实现已退役，callLLM 一律委托 adapters/ai/gateway
// 唯一网关（N 模型排队 + 熔断轮询）。sanitizeForLog / buildFunctionTool
// 等导出面保留兼容（根 tests 与调用方仍在引用）。

import { completeText } from "@/adapters/ai/gateway/engine";

export function sanitizeForLog(input: string): string {
  return input
    .replace(/[一-鿿\w.+-]+@[\w-]+\.[\w.-]+/gi, '[EMAIL_REDACTED]')
    .replace(/\b1[3-9]\d{9}\b/g, '[PHONE_REDACTED]')
    .replace(/\d{17}[\dXx]/g, '[ID_REDACTED]')
    .substring(0, 4000)
}

let llmLogCounter = 0

async function writeLlmLog(
  provider: string,
  model: string,
  prompt: string,
  response: string,
  tokensUsed: number,
  latencyMs: number,
): Promise<void> {
  try {
    const { createClient } = await import('@supabase/supabase-js')
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SERVICE_ROLE_KEY
    if (!supabaseUrl || !serviceKey) return
    const sb = createClient(supabaseUrl, serviceKey)
    await sb.from('llm_logs').insert({
      provider,
      model,
      prompt: sanitizeForLog(prompt),
      response: sanitizeForLog(response),
      tokens_used: tokensUsed,
      latency_ms: latencyMs,
    })
  } catch {
    // non-fatal — logging failure must not break the calling flow
  }
}

export interface LLMConfig {
  provider: 'gemini'
  model: string
  apiKey?: string
}

export interface FunctionCallTool {
  name: string
  description?: string
  parameters: Record<string, unknown>
}

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

const defaultConfig: LLMConfig = {
  provider: 'gemini',
  model: 'gemini-3.5-flash',
  apiKey: process.env.GEMINI_API_KEY,
}

export async function callLLM(
  messages: LLMMessage[],
  tools?: FunctionCallTool[],
  config: LLMConfig = defaultConfig,
): Promise<string> {
  // Function-calling 工具面在网关层未开放（无现调用方依赖）：显式抛错而非静默忽略。
  if (tools && tools.length > 0) {
    throw new Error('Function tools are not supported via unified gateway')
  }

  const startTime = Date.now()
  const outcome = await completeText({
    task: "chat",
    messages,
    temperature: 0.3,
    maxTokens: 8192,
    timeoutMs: 30_000,
  })
  if (!outcome.ok) {
    throw new Error(`LLM gateway unavailable: ${outcome.detail ?? "no providers"}`)
  }

  const latencyMs = Date.now() - startTime
  llmLogCounter++
  if (llmLogCounter <= 10 || llmLogCounter % 10 === 0) {
    void writeLlmLog(
      outcome.provider ?? config.provider,
      config.model,
      JSON.stringify(messages),
      outcome.content,
      0,
      latencyMs,
    )
  }

  return outcome.content
}

export function buildFunctionTool(
  name: string,
  schema: Record<string, unknown>,
): FunctionCallTool {
  return {
    name,
    description: `Extract structured data for ${name}`,
    parameters: {
      type: 'object',
      properties: schema,
      required: [],
    },
  }
}
