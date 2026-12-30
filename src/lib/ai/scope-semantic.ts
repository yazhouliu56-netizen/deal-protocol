/**
 * 范围建议服务端语义增强（全站重整第 4B 批，IO 层包装）：
 * - 纯函数 adviseWarrantyScope / adviseRevisionScope 保持同步极速确定性判定不动（兜底 + 前端实时）；
 * - 仅当纯函数落在中档（质保 manual / 修改 unclear）时才以 4000ms 短超时调网关 judge 结构化判定，
 *   明确档位直接用纯函数结果（省成本、防误翻）；
 * - 入模文本先经 scrubPiiForModel；无 Key/超时/坏回包/非法枚举一律秒回纯函数结果，绝不抛进业务主链。
 */
import { completeText } from "@/adapters/ai/gateway/engine";
import { extractJsonObject } from "@/base/ai/json-extract";
import { scrubPiiForModel } from "@/base/risk/pii-scrub";
import {
  adviseWarrantyScope,
  type WarrantyScopeAdvice,
} from "@/lib/warranty/scope-advice";
import {
  adviseRevisionScope,
  REVISION_SCOPE_LABELS,
  type RevisionScopeAdvice,
} from "@/base/contracts/revision-scope-advice";

const SEMANTIC_TIMEOUT_MS = 4000;

function clampScore(v: unknown, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function cleanRationale(v: unknown, fallback: string[]): string[] {
  if (!Array.isArray(v)) return fallback;
  const out = v
    .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    .map((s) => scrubPiiForModel(s.trim()).slice(0, 160))
    .slice(0, 4);
  return out.length > 0 ? out : fallback;
}

export type WarrantyScopeInput = Parameters<typeof adviseWarrantyScope>[0];

/** 质保超范围申辩语义增强：非 manual 直用纯函数；manual 时尝试 judge 结构化判定，失败回纯函数。 */
export async function enhanceWarrantyScopeAdvice(
  input: WarrantyScopeInput,
): Promise<WarrantyScopeAdvice> {
  const sync = adviseWarrantyScope(input);
  if (sync.recommendation !== "manual") return sync;
  try {
    const outcome = await completeText({
      task: "judge",
      jsonMode: true,
      timeoutMs: SEMANTIC_TIMEOUT_MS,
      maxTokens: 300,
      temperature: 0.2,
      messages: [
        {
          role: "system",
          content:
            "你是质保范围初审员。判断服务方申辩是否成立：问题确属原合同范围外的新损坏/其他部位/其他工种则 recommendation=uphold_scope；属原问题复发或未达约定效果则 in_warranty；证据不足不明确则 manual。只回 JSON：{\"recommendation\":\"uphold_scope|in_warranty|manual\",\"score\":0-100,\"rationale\":[\"简明理由\"]}，score 越高越像超范围。",
        },
        {
          role: "user",
          content: [
            `原合同类目：${scrubPiiForModel(String(input.contractCategory ?? "")) || "（未注明）"}`,
            `需求方返修说明：${scrubPiiForModel(String(input.claimReason ?? ""))}`,
            `服务方申辩说明：${scrubPiiForModel(String(input.providerReason ?? ""))}`,
            `双方照片数：需求方 ${input.customerPhotoCount} 张 / 服务方 ${input.providerPhotoCount} 张`,
          ].join("\n"),
        },
      ],
    });
    if (!outcome.ok) return sync;
    const p = extractJsonObject<{ recommendation?: unknown; score?: unknown; rationale?: unknown }>(outcome.content);
    if (!p) return sync;
    if (p.recommendation !== "uphold_scope" && p.recommendation !== "in_warranty" && p.recommendation !== "manual") {
      return sync;
    }
    return {
      recommendation: p.recommendation,
      score: clampScore(p.score, sync.score),
      rationale: cleanRationale(p.rationale, sync.rationale),
    };
  } catch {
    return sync;
  }
}

export type RevisionScopeSemanticInput = Parameters<typeof adviseRevisionScope>[0];

/** 线上修改范围语义增强：非 unclear 直用纯函数；unclear 时尝试 judge 结构化判定，失败回纯函数。 */
export async function enhanceRevisionScopeAdvice(
  input: RevisionScopeSemanticInput,
): Promise<RevisionScopeAdvice> {
  const sync = adviseRevisionScope(input);
  if (sync.recommendation !== "unclear") return sync;
  try {
    const outcome = await completeText({
      task: "judge",
      jsonMode: true,
      timeoutMs: SEMANTIC_TIMEOUT_MS,
      maxTokens: 300,
      temperature: 0.2,
      messages: [
        {
          role: "system",
          content:
            "你是免费修改范围初审员。判断买家本次退回诉求属原交付范围内的修正（in_scope）、疑似超出原范围的新增扩展（likely_out_of_scope）还是不明确（unclear）。只回 JSON：{\"recommendation\":\"in_scope|likely_out_of_scope|unclear\",\"score\":0-100,\"rationale\":[\"简明理由\"]}，score 越高越像超范围扩展。",
        },
        {
          role: "user",
          content: [
            `原协议范围摘要：${scrubPiiForModel(String(input.scopeSummary ?? "")) || "（无摘要）"}`,
            `本次退回说明：${scrubPiiForModel(String(input.comment ?? ""))}`,
            `退回轮次：第 ${sync.round} 次免费修改`,
          ].join("\n"),
        },
      ],
    });
    if (!outcome.ok) return sync;
    const p = extractJsonObject<{ recommendation?: unknown; score?: unknown; rationale?: unknown }>(outcome.content);
    if (!p) return sync;
    if (p.recommendation !== "in_scope" && p.recommendation !== "likely_out_of_scope" && p.recommendation !== "unclear") {
      return sync;
    }
    return {
      recommendation: p.recommendation,
      label: REVISION_SCOPE_LABELS[p.recommendation],
      score: clampScore(p.score, sync.score),
      rationale: cleanRationale(p.rationale, sync.rationale),
      round: sync.round,
    };
  } catch {
    return sync;
  }
}
