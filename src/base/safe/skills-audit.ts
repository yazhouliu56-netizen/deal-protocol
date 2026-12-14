/**
 * 技能风险规则核（3A Task1 纯函数）：大白话技能描述 → 标签抽取 + 风险分级。
 *
 * 职责边界：确定性规则地板（LLM 不可用时兜底、可用时也只允许在规则分级之上）：
 * - high：法定持证/高敏行业关键词命中即 high（医疗、高压电工、特种作业、驾驶等）；
 * - medium：需经验但无法定门槛的技能（维修安装、搬运、宠物护理等）；无命中默认 low。
 * - tags：常见技能词表扫描 + 自由文本切分兜底（去重、限长限量）。
 * 路由层（/api/provider/skills/audit）负责调网关并与本核结果取 max 合并。
 */

export type SkillsRiskTier = "low" | "medium" | "high";
export type SkillsGate = "OPEN" | "CERT_REQUIRED";

/** 批11：正式接单核心专长标签上限——最多 3 个（映射 ammo 标准类目进供给池）。
 *  个人经历自述（experience 文本/bio）仍自由填写，只有主推类目标签收口到 3 个，防万金油乱抢。 */
export const MAX_CORE_SKILL_TAGS = 3;

/** 核心标签收口：去空白、去重、保序截断到 MAX_CORE_SKILL_TAGS。 */
export function capCoreSkillTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags ?? []) {
    const t = String(raw ?? "").trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length >= MAX_CORE_SKILL_TAGS) break;
  }
  return out;
}

/** 法定持证/高敏关键词（命中即 high）：医疗、高压电工、特种作业、驾驶等。 */
export const HIGH_RISK_KEYWORDS: readonly string[] = [
  "医疗", "医生", "护士", "外科", "手术", "麻醉", "放射",
  "高压电工", "电工证", "特种作业", "高空作业", "电梯工",
  "燃气", "叉车", "起重", "焊工", "焊接",
  "驾驶", "货运", "保育", "幼师", "心理咨询", "律师",
];

/** 需经验技能关键词（命中即 medium）。 */
export const MEDIUM_RISK_KEYWORDS: readonly string[] = [
  "维修", "安装", "水电", "空调", "家电", "搬运", "搬家",
  "宠物", "美容", "美甲", "按摩", "推拿", "健身教练",
  "厨师", "疏通", "刷墙", "油漆", "木工", "瓦工",
];

/** 常见技能词表（标签抽取扫描源）。 */
export const SKILL_LEXICON: readonly string[] = [
  "日常保洁", "深度保洁", "收纳整理", "衣柜整理", "家电维修", "空调清洗",
  "水电维修", "管道疏通", "搬家搬运", "做饭", "陪护", "代驾",
  "安装家具", "刷墙油漆", "除甲醛", "宠物喂养", "遛狗", "陪诊",
  "电脑维修", "手机维修", "美甲", "化妆", "摄影", "剪发",
];

const RISK_RANK: Record<SkillsRiskTier, number> = { low: 0, medium: 1, high: 2 };

/** 两分级取更严者（保守合并：LLM 不得把规则命中的高敏降级）。 */
export function mergeRiskTier(a: SkillsRiskTier, b: SkillsRiskTier): SkillsRiskTier {
  return RISK_RANK[a] >= RISK_RANK[b] ? a : b;
}

/** 规则风险分级：high 关键词 > medium 关键词 > low。 */
export function assessSkillsRiskByRules(text: string): SkillsRiskTier {
  const t = text || "";
  if (HIGH_RISK_KEYWORDS.some((k) => t.includes(k))) return "high";
  if (MEDIUM_RISK_KEYWORDS.some((k) => t.includes(k))) return "medium";
  return "low";
}

/** 规则标签抽取：先扫词表，未命中再按标点切分自由文本兜底。 */
export function extractSkillTagsByRules(text: string): string[] {
  const t = (text || "").trim();
  if (!t) return [];
  const hits = SKILL_LEXICON.filter((k) => t.includes(k));
  if (hits.length > 0) return hits.slice(0, 20);
  const parts = t
    .split(/[，。；、\n·/|]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && s.length <= 30);
  return [...new Set(parts)].slice(0, 20);
}

/** 风险分级 → 门禁位：high = CERT_REQUIRED（需补证照），其余 OPEN。 */
export function skillsGateFor(tier: SkillsRiskTier): SkillsGate {
  return tier === "high" ? "CERT_REQUIRED" : "OPEN";
}
