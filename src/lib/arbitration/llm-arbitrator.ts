import { callLLM } from "@/lib/llm"
import { extractJsonObject } from "@/base/ai/json-extract"
import { normalizeEvidenceText } from "@/base/ai/evidence-normalize"
import type { ArbitrationRequest, ArbitrationVerdict } from "./types"
import { civilCodePromptBlock } from "./civil-code"

const SYSTEM_PROMPT = `你是一个中立公正的在线争议仲裁员。你的职责是根据事实做出公平裁决。
核心原则：
- 依据双方提供的证据做出判断
- 保护诚信交易，惩罚欺诈和违约
- 裁决应清晰、可执行、有依据
- 裁决金额必须在合同金额范围内
${civilCodePromptBlock()}`

function buildPrompt(req: ArbitrationRequest): string {
  return `请裁决以下争议：

服务: ${req.serviceTitle}
合同金额: ¥${req.contractAmount}
发起方: 发起方 发起争议
争议原因: ${req.reason}
发起方证据陈述：${normalizeEvidenceText(req.evidence) || "暂未提交"}
被投诉方反证陈述：${normalizeEvidenceText(req.responderEvidence) || "暂未提交"}

请按以下JSON格式返回裁决（不要任何额外文字）：
{
  "resolution": "简要裁决说明（30字以内）",
  "providerAmount": 服务提供方获得的金额,
  "customerAmount": 客户获得的金额,
  "loser": "provider" 或 "customer" 或 "none",
  "confidence": 0-1之间的置信度
}

注意：
- providerAmount + customerAmount 必须等于 ${req.contractAmount}
- loser 填写败诉方，双方都有过错填 "none"`
}

export async function singleArbitrate(req: ArbitrationRequest): Promise<ArbitrationVerdict> {
  const prompt = buildPrompt(req)

  const raw = await callLLM(SYSTEM_PROMPT, prompt, { temperature: 0.2, task: "judge", jsonMode: true })
  const result = extractJsonObject<{ resolution?: string; providerAmount?: number; customerAmount?: number; loser?: string; confidence?: number }>(raw)
  if (!result) throw new Error("non-JSON arbitration reply")

  // 整数分守恒：服务方额钳制到 [0, 总额]，客户额 = 总额 − 服务方额（和恒等于合同额，杜绝双边独立钳制 200% 出账）
  const totalCents = Math.max(0, Math.round((Number(req.contractAmount) || 0) * 100))
  const rawProviderCents = Math.round(Number(result.providerAmount) * 100)
  const providerCents = Number.isFinite(rawProviderCents)
    ? Math.max(0, Math.min(totalCents, rawProviderCents))
    : Math.round(totalCents / 2)
  const customerCents = totalCents - providerCents
  const providerAmount = providerCents / 100
  const customerAmount = customerCents / 100

  let loserId = ""
  if (result.loser === "provider") loserId = req.responderId
  else if (result.loser === "customer") loserId = req.initiatorId
  // else loserId stays "" — no penalty

  return {
    resolution: result.resolution ?? "AI 自动裁决",
    providerAmount,
    customerAmount,
    confidence: result.confidence ?? 0.7,
    loserId,
    source: "single",
  }
}
