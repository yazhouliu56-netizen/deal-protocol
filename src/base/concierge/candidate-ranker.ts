/**
 * 管家候选代谈排序纯核（第 2 切片）：确定性评分，零 IO、零框架依赖。
 * 输入全部为服务端脱敏后的候选字段（昵称/布尔资质/信用/报价），
 * 输出主推与备选序列及可读推荐理由标签，绝不生成 PII 或敏感词。
 * 优先级：家庭固定熟人 > 双核资质（实名+无犯罪）> 同性别匹配 > 预算友好/信用。
 */

import { scoreSoftTraitFit } from "../matching/soft-profile";
import { evaluateFirstProposalBias } from "../matching/hybrid-rerank";

export type RankedGender = "male" | "female";

export interface RankCandidateInput {
  quoteId: string;
  providerId: string;
  displayName: string;
  avatarPreset?: string;
  quoteAmount: number;
  verified: boolean;
  hasPoliceClearance: boolean;
  verifiedGender?: RankedGender | null;
  creditScore: number;
  isFixedProvider: boolean;
  householdServiceCount: number;
  note?: string;
  /** 第2切片软画像透出（服务端脱敏字段，全部可缺省；缺省按中性计分）。 */
  softTags?: string[];
  traitScores?: Record<string, number>;
  responseReliability?: number | null;
  aiSummary?: string | null;
}

export interface RankContext {
  /** 预算上限（需求价或参考价上限）；null/缺省按中性计分不臆测。 */
  budgetCapYuan?: number | null;
  /** 需求或家庭记忆是否要求优先同性别服务者。 */
  sameGenderRequested?: boolean;
  /** 期望性别（调用方可知时传入，未知则不加分也不扣分）。 */
  preferredGender?: RankedGender | null;
  /** 是否优先匹配家庭固定熟人（默认 true）。 */
  preferFixedProvider?: boolean;
  /** 需求侧软期望信号（服务端抽取的特质键数组）；缺省不计软契合分。 */
  demandSoftSignals?: string[];
  /** 需求创建至今分钟数（反先发偏差轻提示判定）；未知传 null 不提示。 */
  demandAgeMinutes?: number | null;
}

export interface RankedCandidate extends RankCandidateInput {
  score: number;
  reasons: string[];
  /** 软契合分（仅上下文带软信号时产出，供首报轻提示判定与审计）。 */
  softFitScore?: number;
}

export interface RankResult {
  recommended: RankedCandidate | null;
  alternatives: RankedCandidate[];
  ranked: RankedCandidate[];
  /** 反先发偏差善意提示（满足条件时为温和提示文案，否则 null；绝不阻断锁单）。 */
  waitHint: string | null;
}

const SCORE = {
  fixedInBudget: 38,
  fixedOverBudget: 22,
  fixedWhenNotPreferred: 18,
  verified: 14,
  policeClearance: 16,
  genderMatch: 12,
  budgetWithin: 10,
  budgetNear: 4,
  budgetUnknown: 5,
  softFitMax: 12,
  reliabilityMax: 4,
} as const;

/** 摘要清洗：邮箱/长数字串/手机号掩码后截断（服务端已清洗时幂等，纯核再兜一层）。 */
function scrubSummary(text: string): string {
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "***@***")
    .replace(/(?<!\d)(?:\d{17}[\dXx]|\d{15,19})(?!\d)/g, (m) => `${m.slice(0, 4)}********${m.slice(-4)}`)
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, (m) => `${m.slice(0, 3)}****${m.slice(-4)}`)
    .slice(0, 140);
}

function clampCredit(score: unknown): number {
  const n = typeof score === "number" && Number.isFinite(score) ? score : 0;
  return Math.min(100, Math.max(0, n));
}

function scoreCandidate(c: RankCandidateInput, ctx: RankContext): RankedCandidate {
  const reasons: string[] = [];
  let score = 0;
  const cap = typeof ctx.budgetCapYuan === "number" && ctx.budgetCapYuan > 0 ? ctx.budgetCapYuan : null;
  const withinBudget = cap === null ? null : c.quoteAmount <= cap;

  // 1) 家庭固定熟人（预算约束内强加权；关优先开关时仍给弱加权）
  if (c.isFixedProvider) {
    if (ctx.preferFixedProvider === false) score += SCORE.fixedWhenNotPreferred;
    else score += withinBudget === false ? SCORE.fixedOverBudget : SCORE.fixedInBudget;
    reasons.push("家庭固定熟人");
  }

  // 2) 双核资质：实名 + 无犯罪证明已核（服务端仅输出布尔，不含证件信息）
  if (c.verified) {
    score += SCORE.verified;
    reasons.push("实名已核");
  }
  if (c.hasPoliceClearance) {
    score += SCORE.policeClearance;
    reasons.push("无犯罪证明已核");
  }

  // 3) 同性别偏好匹配（仅当请求方性别已知且命中时加分）
  if (ctx.sameGenderRequested && ctx.preferredGender && c.verifiedGender && c.verifiedGender === ctx.preferredGender) {
    score += SCORE.genderMatch;
    reasons.push("同性别优先匹配");
  }

  // 4) 预算友好度 + 信用 + 历史合作熟悉度
  if (withinBudget === true) {
    score += SCORE.budgetWithin;
    reasons.push("报价在预算内");
  } else if (withinBudget === false) {
    score += c.quoteAmount <= cap! * 1.15 ? SCORE.budgetNear : 0;
  } else {
    score += SCORE.budgetUnknown;
  }
  const credit = clampCredit(c.creditScore);
  score += (credit / 100) * 8;
  if (credit >= 80) reasons.push("信用良好");
  const serviceCount = typeof c.householdServiceCount === "number" && c.householdServiceCount > 0 ? Math.floor(c.householdServiceCount) : 0;
  if (serviceCount > 0) {
    score += Math.min(serviceCount, 10) * 0.5;
    reasons.push(`合作过 ${serviceCount} 次`);
  }

  // 5) 第2切片软契合 + 响应可靠度（仅可选字段存在时计分；绝不按报价提交顺序/数组下标加分）
  let softFitScore: number | undefined;
  const signals = Array.isArray(ctx.demandSoftSignals) ? ctx.demandSoftSignals : [];
  if (signals.length > 0) {
    const fit = scoreSoftTraitFit(signals, { softTags: c.softTags, traitScores: c.traitScores });
    softFitScore = fit.score;
    score += ((fit.score - 50) / 50) * SCORE.softFitMax;
    for (const r of fit.reasons) if (!reasons.includes(r)) reasons.push(r);
  }
  const rel = typeof c.responseReliability === "number" && Number.isFinite(c.responseReliability)
    ? Math.min(1, Math.max(0, c.responseReliability))
    : null;
  if (rel !== null) {
    score += Math.min(SCORE.reliabilityMax, Math.max(-SCORE.reliabilityMax, (rel - 0.75) * 16));
    if (rel >= 0.85 && !reasons.includes("响应可靠积极")) reasons.push("响应可靠积极");
  }
  const softTags = (c.softTags ?? []).filter((t): t is string => typeof t === "string" && !!t).slice(0, 3);
  const aiSummary = typeof c.aiSummary === "string" && c.aiSummary.trim() ? scrubSummary(c.aiSummary) : null;
  return { ...c, softTags, aiSummary, softFitScore, score: Math.round(score * 10) / 10, reasons };
}

/**
 * 确定性排序：总分降序 → 报价升序 → 信用降序 → quoteId 字典序（同分可枚举可测）。
 * 无有效候选（空数组/金额非法）时 recommended 为 null、ranked 为空数组。
 */
export function rankCandidates(candidates: RankCandidateInput[], ctx: RankContext = {}): RankResult {
  const valid = (candidates ?? []).filter(
    (c) => c && typeof c.quoteId === "string" && c.quoteId && Number.isFinite(c.quoteAmount) && c.quoteAmount > 0,
  );
  const ranked = valid
    .map((c) => scoreCandidate(c, ctx))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (a.quoteAmount !== b.quoteAmount) return a.quoteAmount - b.quoteAmount;
      if (b.creditScore !== a.creditScore) return b.creditScore - a.creditScore;
      return a.quoteId < b.quoteId ? -1 : a.quoteId > b.quoteId ? 1 : 0;
    });
  const top = ranked[0] ?? null;
  const bias = evaluateFirstProposalBias({
    demandAgeMinutes: typeof ctx.demandAgeMinutes === "number" && Number.isFinite(ctx.demandAgeMinutes) ? ctx.demandAgeMinutes : null,
    quoteCount: ranked.length,
    isFixedProvider: top?.isFixedProvider ?? false,
    softFitScore: top?.softFitScore ?? 50,
  });
  return {
    recommended: top,
    alternatives: ranked.slice(1),
    ranked,
    waitHint: bias.shouldShowWaitHint ? bias.reasonText : null,
  };
}

/** 推荐理由标签的安全子集（供卡片徽章渲染，白名单外字段不透出）。 */
export function badgeLabels(c: Pick<RankedCandidate, "verified" | "hasPoliceClearance" | "isFixedProvider">): string[] {
  const out: string[] = [];
  if (c.isFixedProvider) out.push("家庭固定熟人");
  if (c.verified) out.push("实名已核");
  if (c.hasPoliceClearance) out.push("无犯罪证明已核");
  return out;
}
