/**
 * 服务者 AI 接单副驾纯核（双边智能匹配第 3 切片）：
 * 由脱敏需求摘要 + 本人脱敏画像确定性生成契合分、行前禁忌提醒、理性价格提示与接单留言草稿；
 * 零画像新手只用诚实措辞绝不编造口碑，输出不回显需求原文细节（仅常量化短语），零 PII。
 */
import {
  extractDemandSoftSignals,
  scoreSoftTraitFit,
  scrubSoftProfilePii,
  type SoftTraitFitProfile,
  type SoftTraitKey,
} from "./soft-profile";

export interface ProviderCopilotDemandInput {
  title?: string | null;
  description?: string | null;
  category?: string | null;
  homeRules?: unknown;
  householdTaboos?: unknown;
  budgetYuan?: number | null;
  priceMinYuan?: number | null;
  priceMaxYuan?: number | null;
}

export interface ProviderCopilotProfileInput extends SoftTraitFitProfile {
  responseReliability?: number | null;
  skills?: string[];
  verified?: boolean;
  hasPoliceClearance?: boolean;
}

export interface ProviderOrderCopilot {
  fitScore: number;
  fitLabel: string;
  matchedStrengths: string[];
  tabooHighlights: string[];
  priceTip: string;
  suggestedReply: string;
  mySoftTags: string[];
  myResponseReliability: number;
}

const TABOO_LINES: Record<SoftTraitKey, string> = {
  patient_gentle: "请动作轻柔、耐心细致，给长辈留足沟通时间",
  punctual_reliable: "优先准时到场，请提前规划出行时间",
  elder_friendly: "家中有长辈，请放慢语速、耐心沟通",
  pet_friendly: "家中有宠物，请提前确认是否介意并做好防护",
  smoke_free: "室内禁烟，请保持清新整洁",
  detail_oriented: "请细致检查，收尾前复核到位",
  safety_conscious: "注意用电与财物安全，离开时确认关闭水电",
  neat_cleanup: "请收尾利落，恢复现场整洁",
  tech_helpful: "可主动协助长辈操作手机与扫码",
  responsive_pro: "请保持联系畅通，及时回复消息",
};

const REPLY_CLAUSES: Record<SoftTraitKey, string> = {
  patient_gentle: "动作轻柔、不催促",
  punctual_reliable: "提前规划并准时到场",
  elder_friendly: "与长辈耐心沟通",
  pet_friendly: "提前确认宠物安排并做好防护",
  smoke_free: "保持室内无烟清新",
  detail_oriented: "完工前细致检查并复核",
  safety_conscious: "注意用电与财物安全",
  neat_cleanup: "收尾利落、恢复整洁",
  tech_helpful: "可协助长辈使用手机",
  responsive_pro: "保持及时回复",
};

function fmtYuan(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10);
}

function buildPriceTip(demand: ProviderCopilotDemandInput): string {
  const min = typeof demand.priceMinYuan === "number" && Number.isFinite(demand.priceMinYuan) && demand.priceMinYuan > 0 ? demand.priceMinYuan : null;
  const max = typeof demand.priceMaxYuan === "number" && Number.isFinite(demand.priceMaxYuan) && demand.priceMaxYuan > 0 ? demand.priceMaxYuan : null;
  const budget = typeof demand.budgetYuan === "number" && Number.isFinite(demand.budgetYuan) && demand.budgetYuan > 0 ? demand.budgetYuan : null;
  if (min !== null && max !== null && max >= min) {
    const where = budget === null ? "" : budget < min ? `，预算 ¥${fmtYuan(budget)} 略低于区间下限` : budget > max ? `，预算 ¥${fmtYuan(budget)} 高于区间上限` : `，预算 ¥${fmtYuan(budget)} 位于区间内`;
    return `平台参考区间 ¥${fmtYuan(min)}–¥${fmtYuan(max)}${where}，建议结合工时与耗材在区间内理性报价，过低报价可能影响履约质量。`;
  }
  if (budget !== null) {
    return `该单预算约 ¥${fmtYuan(budget)}，建议结合工时与耗材理性报价，避免过低报价影响履约质量与口碑。`;
  }
  return "平台暂无该类目的参考区间，请按实际工时与材料合理报价。";
}

export function buildProviderOrderCopilot(
  demand: ProviderCopilotDemandInput,
  profile: ProviderCopilotProfileInput,
): ProviderOrderCopilot {
  const signals = extractDemandSoftSignals({
    title: demand.title ?? undefined,
    description: demand.description ?? undefined,
    homeRules: demand.homeRules,
    householdTaboos: demand.householdTaboos,
  });
  const fit = scoreSoftTraitFit(signals, profile);
  const fitLabel = fit.score >= 80 ? "高度契合" : fit.score >= 60 ? "良好匹配" : "常规参考";

  const mySoftTags = (profile.softTags ?? []).filter((t): t is string => typeof t === "string" && !!t).slice(0, 3);
  const relRaw = typeof profile.responseReliability === "number" && Number.isFinite(profile.responseReliability) ? profile.responseReliability : 0.75;
  const myResponseReliability = Math.round(Math.min(1, Math.max(0, relRaw)) * 1000) / 1000;

  // 自身真实命中：软契合理由优先，技能与需求文本真实重合者补位（最多 3 枚，零编造）
  const demandText = `${demand.category ?? ""} ${demand.title ?? ""} ${demand.description ?? ""}`;
  const skillHits = (profile.skills ?? [])
    .filter((s): s is string => typeof s === "string" && s.trim().length >= 2)
    .filter((s) => demandText.includes(s.trim()))
    .map((s) => `擅长技能：${scrubSoftProfilePii(s.trim()).slice(0, 24)}`);
  const matchedStrengths: string[] = [];
  for (const s of [...fit.reasons, ...skillHits]) {
    if (matchedStrengths.length < 3 && !matchedStrengths.includes(s)) matchedStrengths.push(s);
  }

  const tabooHighlights = signals.slice(0, 4).map((key) => TABOO_LINES[key]);
  const clauses = signals.slice(0, 4).map((key) => REPLY_CLAUSES[key]);
  const clauseText = clauses.length > 0 ? `我会提前注意：${clauses.join("；")}` : "我会先与您确认现场细节再开工";

  const hasPortraitEvidence = mySoftTags.length > 0 || matchedStrengths.length > 0;
  const strengthPart = hasPortraitEvidence
    ? `我的相关特质包括${matchedStrengths.slice(0, 3).join("、") || mySoftTags.join("、")}，做事踏实守信。`
    : "我是平台新入驻服务者，暂无足够口碑标签积累，我会认真沟通并按约定时间履约、完工留痕。";
  const suggestedReply = scrubSoftProfilePii(
    `您好，我是平台生活服务者。${strengthPart}${clauseText}。报价会结合实际工时与材料合理给出，期待为您服务。`,
  ).slice(0, 350);

  return {
    fitScore: fit.score,
    fitLabel,
    matchedStrengths,
    tabooHighlights,
    priceTip: buildPriceTip(demand),
    suggestedReply,
    mySoftTags,
    myResponseReliability,
  };
}
