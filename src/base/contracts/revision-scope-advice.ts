/**
 * 纯线上免费修改「防白嫖」范围建议纯函数（第 5 刀，与质保超范围申辩初审同族形态）：
 * - 确定性信号打分：比对原协议范围摘要与买家本次退回说明，输出建议档 + 简明理由；
 * - 只供双方协商与后台查阅，**绝不自动拦截正常修改权**（硬闸仍在 revisionsUsed 超限门禁）；
 * - 无 IO、无框架依赖（base 纯核）；可选网关辅助判定失败时调用方回落本函数。
 */

export type RevisionScopeRecommendation = "in_scope" | "likely_out_of_scope" | "unclear";

export interface RevisionScopeAdvice {
  recommendation: RevisionScopeRecommendation;
  /** 面向用户可直示的建议档标签。 */
  label: string;
  /** 0~100：越高越像超范围新增（≥65 疑似超范围；≤35 常规契约内）。 */
  score: number;
  rationale: string[];
  /** 本次退回属第几轮免费修改（由调用方传入已用次数+1）。 */
  round: number;
}

export const REVISION_SCOPE_LABELS: Record<RevisionScopeRecommendation, string> = {
  in_scope: "常规契约内微调",
  likely_out_of_scope: "疑似新增需求/超范围扩展，可协商走增项",
  unclear: "范围不明确，建议先协商确认",
};

const OUT_OF_SCOPE_PATTERNS: Array<[RegExp, string]> = [
  [/新增|再加|额外加|顺便|顺带|捎带|一并(做|了|处理)/, "退回说明出现「新增/顺便」类表述，疑似在原交付之外追加工作"],
  [/超出原(来)?(约定|范围|合同)|不在原(合同|单|协议).{0,6}范围|原协议(里|中)?(没有|没提到|未约定)/, "诉求指向原协议约定之外的新增或扩大范围"],
  [/加(一|两|三|几)?(间|个房间|处|项)|多(打扫|清洁|做).{0,6}(一间|一个|一处)|面积.{0,6}(增加|扩大)|改成全屋|全屋都(要|做)/, "诉求涉及扩大服务面积/房间数，超出原单计量口径"],
  [/换成.{0,10}(重新做|新做)|另一个(项目|工程|地方)|新(开|起)一个(需求|项目)/, "诉求疑似更换为另一项独立工作而非修正原交付"],
];

const IN_SCOPE_PATTERNS: Array<[RegExp, string]> = [
  [/没做好|未做好|没修好|未修好|做得不(好|对)|效果差|不达标|未达标/, "退回说明指向原交付质量未达约定（原范围内的修正）"],
  [/漏(了|掉|缺)?|少了|缺了|还有一处|同一处|原位置|原(来)?问题依旧|问题依旧/, "退回说明指向原范围内遗漏/同一处未处理完"],
  [/没达到|未达到约定|和约定.{0,6}(不符|不一样|对不上)|跟说好的.{0,4}(不符|不一样)/, "退回说明主张交付与原约定不一致（原范围内的修正）"],
  [/返工|重新做|再改(一下|改)|改好它|修好/, "退回说明要求对原交付返工修正"],
  [/原(来)?范围|合同内|约定内|按合同(约定)?|本来就该/, "退回说明明确指向原合同/原范围应包含的内容"],
];

/** 从范围摘要提取可比对关键词（≥2 字中文片段/英文词），与说明求交集。 */
function scopeOverlapHits(scopeSummary: string, comment: string): string[] {
  if (!scopeSummary.trim() || !comment.trim()) return [];
  const tokens = scopeSummary
    .split(/[^0-9A-Za-z\u4e00-\u9fa5]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && t.length <= 12);
  const hits: string[] = [];
  for (const tok of new Set(tokens)) {
    if (comment.includes(tok) && !hits.includes(tok)) hits.push(tok);
    if (hits.length >= 3) break;
  }
  return hits;
}

export interface RevisionScopeAdviceInput {
  /** 原协议范围摘要：类目/标题/阶段名/验收标准等拼接文本（调用方组装，越具体越准）。 */
  scopeSummary?: string | null;
  /** 买家本次退回说明原文。 */
  comment: string;
  /** 本次退回轮次（第 1/2/3 次免费修改）；缺省按第 1 次。 */
  round?: number;
}

export function adviseRevisionScope(input: RevisionScopeAdviceInput): RevisionScopeAdvice {
  const comment = String(input.comment ?? "");
  const scopeSummary = String(input.scopeSummary ?? "");
  const roundRaw = Number(input.round);
  const round = Number.isFinite(roundRaw) && roundRaw >= 1 ? Math.floor(roundRaw) : 1;
  const rationale: string[] = [];
  let score = 50;

  for (const [re, label] of OUT_OF_SCOPE_PATTERNS) {
    if (re.test(comment)) {
      score += 20;
      rationale.push(label);
    }
  }
  for (const [re, label] of IN_SCOPE_PATTERNS) {
    if (re.test(comment)) {
      score -= 20;
      rationale.push(label);
    }
  }
  const hits = scopeOverlapHits(scopeSummary, comment);
  if (hits.length > 0) {
    score -= 5 * hits.length;
    rationale.push(`退回说明提及原协议要点（${hits.join("、")}），更像原范围内的修正`);
  }
  score = Math.max(0, Math.min(100, score));
  const recommendation: RevisionScopeRecommendation =
    score >= 65 ? "likely_out_of_scope" : score <= 35 ? "in_scope" : "unclear";
  if (rationale.length === 0) {
    rationale.push("退回说明未命中明确的超范围或原范围修复信号，建议结合原协议再核对");
  }
  return { recommendation, label: REVISION_SCOPE_LABELS[recommendation], score, rationale, round };
}
