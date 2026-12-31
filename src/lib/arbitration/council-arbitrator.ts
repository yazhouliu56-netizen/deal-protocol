import { completeText } from "@/adapters/ai/gateway/engine";
import { extractJsonObject } from "@/base/ai/json-extract";
import { normalizeEvidenceText } from "@/base/ai/evidence-normalize";
import type { ArbitrationRequest, ArbitrationVerdict, CouncilVote } from "./types";
import { civilCodePromptBlock, precedentsPromptBlock } from "./civil-code";

/**
 * 议会仲裁轨（全站重整第 4A 批真投票重写）：
 * - 三视角经统一网关 judge 档真实评审（结构化 JSON：金额 + loser + 置信度），票面模型如实标注网关命中模型；
 * - 协调员终裁同样走 judge 档；终裁不可用时以三票中位数确定性合成（不虚构模型）；
 * - 全部视角无可用模型时诚实回落规则引擎（modelId="rule-engine"，source 如实标注）；
 * - 整数分守恒与单轨同口径：provider 分钳制到 [0,总额]，customer = 总额 − provider；
 * - loser 由最终份额/终裁/多数票真实推导，打通败诉信用扣分链。
 */

const PERSONAS = [
  {
    id: "strict_judge",
    label: "严格法官",
    systemPrompt: `你是一个严格依法裁决的法官。你严格依据合同条款和证据规则做出判断。
- 没有充分证据的诉求一概不支持
- 严格按合同金额分配责任
- 关注法律条文和先例逻辑
- 不接受情感诉求和假设性陈述
${civilCodePromptBlock()}`,
  },
  {
    id: "consumer_advocate",
    label: "消费者保护官",
    systemPrompt: `你是一个倾向于保护消费者的仲裁员。你的核心使命是保护交易中的弱势方。
- 倾向于做出对消费者有利的解释
- 关注服务是否达到合理预期标准
- 考虑用户的实际体验和感受
- 对服务商的义务要求较高`,
  },
  {
    id: "practical_arbitrator",
    label: "商业仲裁员",
    systemPrompt: `你是一个务实的商业仲裁员。你的目标是达成一个双方都能接受的实际方案。
- 关注"什么方案能真正解决问题"
- 考虑执行成本和时间成本
- 倾向于折中方案而非全输全赢
- 重视长期关系和商业合理性`,
  },
];

const COUNCIL_SYSTEM = `你是一个争议仲裁协调员。你的职责是汇总多位仲裁员的意见，分析共识与分歧，做出最终裁决。
规则：
- 多数票优先
- 如果票数分散，以中间方案为准
- 最终裁决必须有清晰的依据`;

type LoserSide = "provider" | "customer" | "none";

function normalizeLoser(v: unknown): LoserSide {
  return v === "provider" || v === "customer" ? v : "none";
}

function clamp01(v: unknown, fallback = 0.7): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

/** 整数分钳制（与单轨同口径）：provider 分钳到 [0,总额]，非法回落半额。 */
function providerCentsClamped(totalCents: number, providerYuan: unknown): number {
  const raw = Math.round(Number(providerYuan) * 100);
  if (!Number.isFinite(raw)) return Math.round(totalCents / 2);
  return Math.max(0, Math.min(totalCents, raw));
}

function totalCentsOf(req: ArbitrationRequest): number {
  return Math.max(0, Math.round((Number(req.contractAmount) || 0) * 100));
}

/** 份额推导 loser：provider 拿 0 → provider 败；provider 拿全额 → customer 败；部分分配 → none。 */
function loserFromShares(providerCents: number, totalCents: number): LoserSide {
  if (totalCents <= 0) return "none";
  if (providerCents <= 0) return "provider";
  if (providerCents >= totalCents) return "customer";
  return "none";
}

function loserIdFor(side: LoserSide, req: ArbitrationRequest): string {
  if (side === "provider") return req.responderId;
  if (side === "customer") return req.initiatorId;
  return "";
}

function buildPrompt(req: ArbitrationRequest): string {
  const precedentBlock = precedentsPromptBlock(req.precedents ?? []);
  const initiatorEvidence = normalizeEvidenceText(req.evidence);
  const responderEvidence = normalizeEvidenceText(req.responderEvidence);
  return `请裁决以下争议：

服务: ${req.serviceTitle}
合同金额: ¥${req.contractAmount}
发起方: ${req.initiatorId} 发起争议
争议原因: ${req.reason}
发起方证据陈述：${initiatorEvidence || "暂未提交"}
被投诉方反证陈述：${responderEvidence || "暂未提交"}
${precedentBlock ? `\n${precedentBlock}\n` : ""}
请按以下JSON格式返回裁决（不要任何额外文字）：
{
  "resolution": "简要裁决说明（30字以内）",
  "providerAmount": 服务提供方获得的金额,
  "customerAmount": 客户获得的金额,
  "loser": "provider" 或 "customer" 或 "none",
  "confidence": 0-1之间的置信度,
  "reasoning": "裁决推理过程"
}

注意：
- providerAmount + customerAmount 必须等于 ${req.contractAmount}
- loser 填写败诉方，双方都有过错填 "none"`;
}

interface PersonaParsed {
  resolution?: unknown;
  providerAmount?: unknown;
  customerAmount?: unknown;
  loser?: unknown;
  confidence?: unknown;
  reasoning?: unknown;
}

/** 单视角真实评审：网关 judge 档结构化输出；失败/坏 JSON 返回 null（绝不捏造票面）。 */
async function personaArbitrate(
  persona: (typeof PERSONAS)[0],
  req: ArbitrationRequest,
): Promise<CouncilVote | null> {
  try {
    const outcome = await completeText({
      task: "judge",
      jsonMode: true,
      temperature: 0.4,
      messages: [
        { role: "system", content: persona.systemPrompt },
        { role: "user", content: buildPrompt(req) },
      ],
    });
    if (!outcome.ok) return null;
    const result = extractJsonObject<PersonaParsed>(outcome.content);
    if (!result) return null;
    const totalCents = totalCentsOf(req);
    const providerCents = providerCentsClamped(totalCents, result.providerAmount);
    return {
      model: outcome.model ?? outcome.provider ?? "unknown",
      persona: persona.id,
      verdict: String(result.resolution ?? "AI 裁决").slice(0, 120),
      providerAmount: providerCents / 100,
      customerAmount: (totalCents - providerCents) / 100,
      confidence: clamp01(result.confidence),
      reasoning: String(result.reasoning ?? "").slice(0, 500),
      loser: normalizeLoser(result.loser),
    };
  } catch {
    return null;
  }
}

const BUYER_SIGNALS = ["未交付", "未完成", "未做", "损坏", "缺件", "失约", "迟到", "未到场", "质量差", "退款", "未验收", "拖延"] as const;
const PROVIDER_SIGNALS = ["已交付", "已完成", "已验收", "完工", "好评", "凭证齐全", "按时", "证据齐全"] as const;

/** 无可用模型时的诚实规则回落：按争议文本信号确定性分摊，如实标注 rule-engine。 */
function ruleFallbackVerdict(req: ArbitrationRequest): ArbitrationVerdict {
  const totalCents = totalCentsOf(req);
  const text = `${req.reason ?? ""} ${normalizeEvidenceText(req.evidence)} ${normalizeEvidenceText(req.responderEvidence)}`;
  const buyerHits = BUYER_SIGNALS.filter((s) => text.includes(s)).length;
  const providerHits = PROVIDER_SIGNALS.filter((s) => text.includes(s)).length;
  const providerPct = Math.max(0, Math.min(100, 50 + (providerHits - buyerHits) * 15));
  const providerCents = Math.round((totalCents * providerPct) / 100);
  const side = loserFromShares(providerCents, totalCents);
  return {
    resolution: "规则引擎回落裁决（无可用模型）",
    providerAmount: providerCents / 100,
    customerAmount: (totalCents - providerCents) / 100,
    confidence: 0.5,
    loserId: loserIdFor(side, req),
    councilVotes: [],
    modelId: "rule-engine",
    source: "council-rule-fallback",
  };
}

export async function councilArbitrate(req: ArbitrationRequest): Promise<ArbitrationVerdict> {
  const totalCents = totalCentsOf(req);
  const settled = await Promise.allSettled(PERSONAS.map((p) => personaArbitrate(p, req)));
  const votes = settled
    .filter((s): s is PromiseFulfilledResult<CouncilVote | null> => s.status === "fulfilled")
    .map((s) => s.value)
    .filter((v): v is CouncilVote => v !== null);

  if (votes.length === 0) return ruleFallbackVerdict(req);

  // 中位数合成（协调员不可用时的确定性兜底）：provider 分取三票中位。
  const sortedCents = votes.map((v) => Math.round(v.providerAmount * 100)).sort((a, b) => a - b);
  let finalProviderCents = sortedCents[Math.floor((sortedCents.length - 1) / 2)];
  let resolution = "议会多数裁决";
  let coordinatorLoser: LoserSide | null = null;
  let coordinatorModel: string | null = null;

  try {
    const outcome = await completeText({
      task: "judge",
      jsonMode: true,
      temperature: 0.2,
      messages: [
        { role: "system", content: COUNCIL_SYSTEM },
        {
          role: "user",
          content: `请汇总以下 ${votes.length} 位仲裁员的裁决意见，做出最终裁决：

${votes.map((v) => `【${PERSONAS.find((p) => p.id === v.persona)?.label ?? v.persona}】
- 裁决: ${v.verdict}
- 服务方分得: ¥${v.providerAmount}
- 客户方分得: ¥${v.customerAmount}
- loser: ${v.loser ?? "none"}
- 置信度: ${v.confidence}
- 推理: ${v.reasoning}`).join("\n\n")}

争议信息：
服务: ${req.serviceTitle}
合同金额: ¥${req.contractAmount}
争议原因: ${req.reason}
发起方证据陈述：${normalizeEvidenceText(req.evidence) || "暂未提交"}
被投诉方反证陈述：${normalizeEvidenceText(req.responderEvidence) || "暂未提交"}

请按JSON格式返回最终裁决：
{
  "resolution": "最终裁决说明（30字以内）",
  "providerAmount": 最终服务方分得金额,
  "customerAmount": 最终客户方分得金额,
  "loser": "provider" 或 "customer" 或 "none"
}
注意：providerAmount + customerAmount 必须等于 ${req.contractAmount}；loser 填写败诉方，双方都有过错填 "none"`,
        },
      ],
    });
    if (outcome.ok) {
      const decision = extractJsonObject<PersonaParsed>(outcome.content);
      if (decision) {
        finalProviderCents = providerCentsClamped(totalCents, decision.providerAmount);
        if (typeof decision.resolution === "string" && decision.resolution) {
          resolution = decision.resolution.slice(0, 120);
        }
        coordinatorLoser = normalizeLoser(decision.loser);
        coordinatorModel = outcome.model ?? outcome.provider ?? null;
      }
    }
  } catch {
    /* 协调员失败走中位数合成，结论不变 */
  }

  // loser 推导优先级：全额份额 > 协调员终裁票 > 视角多数票。
  const shareSide = loserFromShares(finalProviderCents, totalCents);
  let side: LoserSide = shareSide;
  if (side === "none" && coordinatorLoser) side = coordinatorLoser;
  if (side === "none") {
    const counts: Record<LoserSide, number> = { provider: 0, customer: 0, none: 0 };
    for (const v of votes) counts[v.loser ?? "none"] += 1;
    const ranked = (Object.entries(counts) as Array<[LoserSide, number]>).sort((a, b) => b[1] - a[1]);
    side = ranked.length > 0 && ranked[0][1] > (ranked[1]?.[1] ?? 0) ? ranked[0][0] : "none";
  }

  const uniqueModels = [...new Set(votes.map((v) => v.model))];
  const modelId = coordinatorModel ?? (uniqueModels.length === 1 ? uniqueModels[0] : uniqueModels.join("+"));

  return {
    resolution,
    providerAmount: finalProviderCents / 100,
    customerAmount: (totalCents - finalProviderCents) / 100,
    confidence: clamp01(votes.reduce((s, v) => s + v.confidence, 0) / votes.length, 0.5),
    loserId: loserIdFor(side, req),
    councilVotes: votes,
    modelId,
    source: "council",
  };
}
