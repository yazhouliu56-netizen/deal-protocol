export type DisputeTier = "EASY" | "MEDIUM" | "HARD"

export interface ArbitrationRequest {
  disputeId: string
  tier: DisputeTier
  reason: string
  /** 发起方证据（第1C刀：放宽为 unknown，字符串/JSONB 对象均可，仲裁侧统一归一脱敏注入）。 */
  evidence: unknown
  /** 被投诉方反证（第1C刀新增：双向质证平等喂入；缺席即无反证段）。 */
  responderEvidence?: unknown
  contractAmount: number
  serviceTitle: string
  initiatorId: string
  responderId: string
  /** 库内先例引用（可选；缺席即无先例段，不伪造案例）。 */
  precedents?: import("./civil-code").CitedPrecedent[]
}

export interface CouncilVote {
  /** 真实命中模型 ID（网关回传，缺失时如实记 provider 名，绝不虚标）。 */
  model: string
  persona: string
  verdict: string
  providerAmount: number
  customerAmount: number
  confidence: number
  reasoning: string
  /** 该视角票面 loser（provider/customer/none），由模型结构化输出真实解析。 */
  loser?: "provider" | "customer" | "none"
}

export interface ArbitrationVerdict {
  resolution: string
  providerAmount: number
  customerAmount: number
  confidence: number
  loserId: string
  councilVotes?: CouncilVote[]
  /** 4A：裁决真实模型标注（议会轨为各票面模型并集的代表值；规则兜底为 "rule-engine"）。 */
  modelId?: string
  /** 4A：裁决来源如实标注（council=真实议会评审，council-rule-fallback=无模型规则回落）。 */
  source?: "council" | "council-rule-fallback" | "single"
}
