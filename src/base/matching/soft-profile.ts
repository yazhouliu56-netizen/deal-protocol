/**
 * 服务者软语义画像纯核（双边智能匹配第 1 切片）：
 * 仅由公开评价、客观履约率、安全简报与波次响应统计派生非敏特质标签与契约分；
 * 零证据不打标、私密反馈字段从不读取、输出强制 PII 清洗，纯函数无 IO。
 */

export type SoftTraitKey =
  | "patient_gentle"
  | "punctual_reliable"
  | "elder_friendly"
  | "pet_friendly"
  | "smoke_free"
  | "detail_oriented"
  | "safety_conscious"
  | "neat_cleanup"
  | "tech_helpful"
  | "responsive_pro";

export interface SoftTraitDef {
  key: SoftTraitKey;
  label: string;
  keywords: string[];
  fitReason: string;
}

export const SOFT_TRAIT_LEXICON: SoftTraitDef[] = [
  { key: "patient_gentle", label: "耐心温和", keywords: ["耐心", "温和", "动作轻", "轻手轻脚", "脾气好", "慢慢来", "和气"], fitReason: "口碑公认耐心温和" },
  { key: "punctual_reliable", label: "准时守信", keywords: ["准时", "守时", "按时", "从不迟到", "时间观念"], fitReason: "口碑公认准时守信" },
  { key: "elder_friendly", label: "善与长辈沟通", keywords: ["长辈", "老人", "耳背", "沟通耐心", "照顾老人", "独居老人"], fitReason: "善与长辈沟通" },
  { key: "pet_friendly", label: "宠物友好", keywords: ["宠物", "猫咪", "狗狗", "养宠", "爱猫", "爱狗"], fitReason: "宠物友好" },
  { key: "smoke_free", label: "室内无烟洁净", keywords: ["不抽烟", "无烟", "禁烟", "没有烟味"], fitReason: "符合家庭不抽烟习惯" },
  { key: "detail_oriented", label: "细节用心", keywords: ["细致", "仔细", "细节", "认真", "周到", "用心"], fitReason: "做事细致用心" },
  { key: "safety_conscious", label: "安全细致", keywords: ["安全", "注意用电", "注意燃气", "防骗", "小心谨慎", "提醒我"], fitReason: "安全意识细致" },
  { key: "neat_cleanup", label: "收尾利落", keywords: ["收尾", "打扫干净", "整理干净", "恢复原样", "收拾利落", "整洁"], fitReason: "收尾利落整洁" },
  { key: "tech_helpful", label: "懂教长辈用手机", keywords: ["手机", "扫码", "教会我用", "教我用手机", "操作手机"], fitReason: "懂教长辈用手机" },
  { key: "responsive_pro", label: "响应积极", keywords: ["回复快", "秒回", "及时回复", "响应快", "联系及时"], fitReason: "响应积极可靠" },
];

export const SOFT_TRAIT_LABEL_BY_KEY: Record<SoftTraitKey, string> = Object.fromEntries(
  SOFT_TRAIT_LEXICON.map((d) => [d.key, d.label]),
) as Record<SoftTraitKey, string>;

const TRAIT_KEY_SET = new Set<string>(SOFT_TRAIT_LEXICON.map((d) => d.key));
const TRAIT_KEY_BY_LABEL = new Map<string, SoftTraitKey>(SOFT_TRAIT_LEXICON.map((d) => [d.label, d.key]));

/** 维度分对特质的证据映射：守时维→准时，专业维→细节，整洁维→收尾。 */
const DIM_TRAIT: Record<string, SoftTraitKey> = {
  punctuality: "punctual_reliable",
  professionalism: "detail_oriented",
  cleanliness: "neat_cleanup",
};

const DEMAND_SIGNAL_KEYWORDS: Record<SoftTraitKey, string[]> = {
  patient_gentle: ["耐心", "温和", "动作轻", "轻手轻脚", "别催", "慢慢来", "脾气好"],
  punctual_reliable: ["守时", "准时", "别迟到", "不迟到", "按时到达"],
  elder_friendly: ["长辈", "老人", "耳背", "听力", "独居老人", "年纪大", "慢慢说"],
  pet_friendly: ["猫", "狗", "宠物", "养宠", "毛孩"],
  smoke_free: ["不抽烟", "不要抽烟", "无烟", "禁烟", "烟味", "别抽烟"],
  detail_oriented: ["细致", "仔细", "细节", "检查好", "认真仔细"],
  safety_conscious: ["安全", "防骗", "注意用电", "注意燃气", "贵重物品", "小心转账"],
  neat_cleanup: ["收尾", "打扫干净", "恢复原样", "整理干净", "收拾干净"],
  tech_helpful: ["手机", "不会用", "扫码", "教长辈", "用手机"],
  responsive_pro: ["及时回复", "回复快", "秒回", "联系得上"],
};

export interface SoftProfileReviewInput {
  rating?: number | null;
  ratingPunctuality?: number | null;
  ratingProfessionalism?: number | null;
  ratingCleanliness?: number | null;
  passedCount?: number | null;
  tags?: unknown;
  checks?: unknown;
  comment?: string | null;
}

export interface SoftProfileObjectiveInput {
  rate: number | null;
  n: number;
}

export interface SoftProfileWaveStatsInput {
  sentCount: number;
  matchedCount: number;
  declinedCount: number;
}

export interface DeriveProviderSoftProfileInput {
  objectiveRate?: SoftProfileObjectiveInput | null;
  reviews?: SoftProfileReviewInput[];
  safetySummaries?: string[];
  waveStats?: SoftProfileWaveStatsInput;
}

export interface DerivedProviderSoftProfile {
  softTags: string[];
  traitScores: Record<string, number>;
  responseReliability: number;
  deterministicSummary: string;
  reviewCount: number;
  evidenceCounts: Record<string, number>;
}

export interface SoftTraitFitProfile {
  softTags?: string[];
  traitScores?: Record<string, number>;
}

export interface DemandSoftSignalInput {
  description?: unknown;
  title?: unknown;
  homeRules?: unknown;
  householdTaboos?: unknown;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/** 基础 PII 清洗：邮箱、长数字串、11 位手机号掩码（纯文本面，幂等）。 */
export function scrubSoftProfilePii(text: string): string {
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "***@***")
    .replace(/(?<!\d)(?:\d{17}[\dXx]|\d{15,19})(?!\d)/g, (m) => `${m.slice(0, 4)}********${m.slice(-4)}`)
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, (m) => `${m.slice(0, 3)}****${m.slice(-4)}`);
}

function flattenStrings(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 4 || out.length > 80) return out;
  if (typeof value === "string") {
    if (value.trim()) out.push(value);
  } else if (Array.isArray(value)) {
    for (const v of value) flattenStrings(v, out, depth + 1);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out.push(k);
      flattenStrings(v, out, depth + 1);
    }
  }
  return out;
}

function reviewEvidenceText(r: SoftProfileReviewInput): string {
  const parts: string[] = [];
  if (typeof r.comment === "string" && r.comment.trim()) parts.push(scrubSoftProfilePii(r.comment));
  parts.push(...flattenStrings(r.tags).map(scrubSoftProfilePii));
  // 三勾结构化信号转短语证据（态度亲和/仪容整洁/恢复原样），不读任何私密字段
  if (r.checks && typeof r.checks === "object" && !Array.isArray(r.checks)) {
    const c = r.checks as Record<string, unknown>;
    if (c.attitude === true) parts.push("态度亲和耐心");
    if (c.appearance === true) parts.push("仪容整洁干净");
    if (c.restoration === true) parts.push("恢复原样收尾利落");
  } else {
    parts.push(...flattenStrings(r.checks).map(scrubSoftProfilePii));
  }
  return parts.join(" ");
}

/**
 * 拉普拉斯贝叶斯平滑响应可靠度：先验伪计数 M=8（均值 0.750）护航新入驻者；
 * 接单为正证据、拒单按 1.5 倍罚分、已送达未接未拒按弱中性证据计入，结果钳制 [0.200, 0.990]。
 */
export function computeResponseReliability(stats: SoftProfileWaveStatsInput): number {
  const sent = Math.max(0, Math.floor(Number(stats.sentCount) || 0));
  const matched = Math.max(0, Math.floor(Number(stats.matchedCount) || 0));
  const declinedRaw = Math.max(0, Math.floor(Number(stats.declinedCount) || 0));
  const declined = Math.max(0, declinedRaw);
  const ignored = Math.max(0, sent - matched - declined);
  const priorM = 8;
  const alpha = 0.75 * priorM + matched + ignored * 0.25;
  const beta = 0.25 * priorM + declined * 1.5 + ignored * 0.25;
  return round3(clamp(alpha / Math.max(1, alpha + beta), 0.2, 0.99));
}

export function deriveProviderSoftProfile(input: DeriveProviderSoftProfileInput): DerivedProviderSoftProfile {
  const reviews = Array.isArray(input.reviews) ? input.reviews.filter((r) => r && typeof r === "object") : [];
  const texts = reviews.map(reviewEvidenceText);
  const safetyTexts = (Array.isArray(input.safetySummaries) ? input.safetySummaries : [])
    .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    .map((s) => scrubSoftProfilePii(s).slice(0, 500));
  const objective = input.objectiveRate ?? null;
  const wave = input.waveStats ?? { sentCount: 0, matchedCount: 0, declinedCount: 0 };

  const ratings = reviews.map((r) => Number(r.rating)).filter((n) => Number.isFinite(n) && n >= 1 && n <= 5);
  const avgRating = ratings.length > 0 ? ratings.reduce((a, b) => a + b, 0) / ratings.length : null;

  const dimCount = (field: "ratingPunctuality" | "ratingProfessionalism" | "ratingCleanliness") =>
    reviews.filter((r) => Number(r[field]) >= 4).length;
  const dimHitsByTrait = new Map<SoftTraitKey, number>();
  (Object.entries(DIM_TRAIT) as Array<[string, SoftTraitKey]>).forEach(([dim, trait]) => {
    const field = dim === "punctuality" ? "ratingPunctuality" : dim === "professionalism" ? "ratingProfessionalism" : "ratingCleanliness";
    dimHitsByTrait.set(trait, dimCount(field));
  });

  const objectiveStrong = !!objective && objective.n >= 3 && objective.rate !== null && objective.rate >= 0.9;
  const waveResponsiveStrong =
    wave.matchedCount >= 2 && wave.declinedCount === 0 && wave.sentCount >= 3;

  const evidenceCounts: Record<string, number> = {};
  const traitScores: Record<string, number> = {};
  const ranked: Array<{ trait: SoftTraitDef; evidence: number }> = [];

  for (const trait of SOFT_TRAIT_LEXICON) {
    const hits = texts.filter((t) => trait.keywords.some((k) => t.includes(k))).length;
    const dimHits = dimHitsByTrait.get(trait.key) ?? 0;
    const safetyHits = safetyTexts.filter((t) => trait.keywords.some((k) => t.includes(k))).length;
    let evidence = hits + dimHits + safetyHits;
    if (trait.key === "punctual_reliable" && objectiveStrong) evidence += 2;
    if (trait.key === "responsive_pro" && waveResponsiveStrong) evidence += 2;
    evidenceCounts[trait.key] = evidence;

    let base = avgRating !== null ? clamp(0.42 + (avgRating - 3) * 0.08, 0.2, 0.8) : 0.5;
    if (trait.key === "punctual_reliable" && objective && objective.n > 0 && objective.rate !== null) {
      const w = Math.min(1, objective.n / 5) * 0.6;
      base = base * (1 - w) + objective.rate * w;
    }
    let score = base + Math.min(0.32, evidence * 0.07);
    if (trait.key === "punctual_reliable" && objective && objective.n >= 3 && objective.rate !== null && objective.rate < 0.6) {
      score -= 0.08;
    }
    traitScores[trait.key] = round3(clamp(score, 0.05, 0.98));
    // 至少两条独立证据才打标（单条口头夸赞不外溢成标签），上限 6 枚
    if (evidence >= 2) ranked.push({ trait, evidence });
  }

  ranked.sort((a, b) => b.evidence - a.evidence || SOFT_TRAIT_LEXICON.indexOf(a.trait) - SOFT_TRAIT_LEXICON.indexOf(b.trait));
  const softTags = ranked.slice(0, 6).map((r) => r.trait.label);

  const responseReliability = computeResponseReliability(wave);
  const topLabels = softTags.slice(0, 3).join("、");
  const ratingText = reviews.length >= 3 ? "公开评价样本已形成稳定口碑信号" : reviews.length >= 1 ? "公开评价已有真实反馈" : "公开评价样本尚在积累";
  const waveText =
    wave.sentCount >= 3 && wave.matchedCount >= 2 && wave.declinedCount === 0
      ? "波次响应记录显示接单意愿稳定"
      : wave.sentCount >= 3 && wave.matchedCount >= 1
        ? "波次响应记录有真实接单确认"
        : "";
  const deterministicSummary = scrubSoftProfilePii(
    softTags.length > 0
      ? `该服务者以${topLabels}见长，${ratingText}${waveText ? `，${waveText}` : ""}，力求每次履约细致周到。`
      : reviews.length === 0 && wave.sentCount === 0
        ? "该服务者履约记录尚在积累中，平台以中性画像呈现，将随真实履约记录逐步完善。"
        : `该服务者${ratingText}${waveText ? `，${waveText}` : ""}，画像将随更多真实履约记录逐步完善。`,
  ).slice(0, 160);

  return { softTags, traitScores, responseReliability, deterministicSummary, reviewCount: reviews.length, evidenceCounts };
}

export function extractDemandSoftSignals(input: DemandSoftSignalInput = {}): SoftTraitKey[] {
  const corpus = [input.description, input.title, input.homeRules, input.householdTaboos]
    .flatMap((v) => flattenStrings(v))
    .join(" ");
  if (!corpus.trim()) return [];
  return SOFT_TRAIT_LEXICON.filter((t) => DEMAND_SIGNAL_KEYWORDS[t.key].some((k) => corpus.includes(k))).map((t) => t.key);
}

export function scoreSoftTraitFit(
  demandSignals: string[],
  providerProfile: SoftTraitFitProfile,
): { score: number; reasons: string[] } {
  const signals = SOFT_TRAIT_LEXICON.map((t) => t.key).filter((k) => demandSignals.includes(k));
  if (signals.length === 0) return { score: 50, reasons: [] };

  const taggedKeys = new Set<SoftTraitKey>();
  for (const raw of providerProfile.softTags ?? []) {
    if (TRAIT_KEY_SET.has(raw)) taggedKeys.add(raw as SoftTraitKey);
    else if (TRAIT_KEY_BY_LABEL.has(raw)) taggedKeys.add(TRAIT_KEY_BY_LABEL.get(raw)!);
  }

  let score = 50;
  const reasons: string[] = [];
  for (const key of signals) {
    const def = SOFT_TRAIT_LEXICON.find((t) => t.key === key)!;
    const raw = Number(providerProfile.traitScores?.[key]);
    const traitScore = Number.isFinite(raw) ? clamp(raw, 0, 1) : taggedKeys.has(key) ? 0.65 : 0.5;
    const tagged = taggedKeys.has(key);
    score += (traitScore - 0.5) * 36 + (tagged ? 8 : 0);
    if (traitScore >= 0.62 || tagged) reasons.push(def.fitReason);
    else if (traitScore <= 0.38) reasons.push(`${def.label}信号偏弱，建议提前确认`);
  }
  return { score: clamp(Math.round(score), 0, 100), reasons };
}
