/**
 * 内容合规三级判定纯模块（12 批重塑，替代 11 批一刀切）：
 * 🔴 hard 仅明确违法红线（性交易/涉毒赌诈/偷拍窃听/暴力/无证行医/涉未成年违法）→ 400 硬拦截；
 * 🟠 soft 着装/年龄/外貌等场景偏好——公开商业场景合法放行，私密场景只给温和中立提醒且不加价；
 * 「女性技师优先」等行业正常偏好全程放行。前后端共用同一口径，地区/品类策略由
 * compliance_profiles 表配置（本模块只做判定，配置读取在服务端注入 context）。
 */

export const COMPLIANCE_MESSAGE =
  "⚠️ 为保障双方安全与平台合规，请勿添加着装诱导、敏感年龄限制或非正规服务要求，请修改后再试";

export const SOFT_COMPLIANCE_MESSAGE =
  "温馨提示：表述中包含着装或筛选条件偏好，可能减少正规服务方的接单意愿；请确认符合场景与公序良俗，平台会加强实名审核与行程守护。";

export type ComplianceTier = "hard" | "soft" | "ok";

export interface ComplianceResult {
  ok: boolean;
  tier: ComplianceTier;
  reasons: string[];
  hardReasons: string[];
  softReasons: string[];
}

export type CompliancePolicy = "allow" | "warn" | "block";

export interface ComplianceContext {
  category?: string | null;
  scene?: string | null;
  region?: string | null;
  /** 模块10 数据库策略注入（compliance_profiles）：着装偏好策略。 */
  attirePolicy?: CompliancePolicy;
  /** 模块10 数据库策略注入：年龄/外貌筛选策略。 */
  agePolicy?: CompliancePolicy;
  /** 模块10 数据库策略注入：硬拦截总开关（false 时红线降级为强提醒留痕）。 */
  hardBlockEnabled?: boolean;
  /** 模块10 场景白名单（管理员/AI 复核加白；4A 红线：仅可放行软规则，硬拦截绝不可压过）。 */
  whitelist?: Array<{ pattern: string; scene?: string }>;
}

const HARD_RULES: Array<{ reason: string; re: RegExp }> = [
  { reason: "明确性交易要求", re: /性服务|陪睡服务|过夜陪睡|援交|卖淫|嫖娼|约炮|包养|一夜情|情色服务|脱衣舞|裸聊|提供性|上门性服务/ },
  { reason: "非正规身体接触要求", re: /(抚摸|触摸|接触|亲吻).{0,8}(胸部|私密|敏感部位)|全裸|裸体服务|脱光衣服|不穿衣服服务/ },
  { reason: "违法违规要求", re: /毒品|赌博服务|网络博彩|诈骗|假证件|代考|偷拍设备|窃听设备|破解密码|走私|枪支交易|制假售假/ },
  { reason: "涉未成年人违法要求", re: /(招募|雇佣|要求).{0,8}未成年|未成年.{0,6}(陪伴服务|性服务|工作)|使用童工/ },
  { reason: "无证行医", re: /无证行医|非法行医|假医生|冒充医生|无证注射/ },
  { reason: "暴力伤害要求", re: /雇人打|打人服务|暴力威胁|伤害他人|报复服务|故意损坏他人/ },
];

/** 🟠 场景偏好模式（着装/年龄/外貌筛选）——命中只进 soft，不扣涉黄帽子。 */
const SOFT_PATTERNS: RegExp[] = [
  /丝袜|情趣内衣|女仆装|兔女郎|性感着装|着装要求|指定服装|特殊服装|cosplay|超短裙|低胸|按要求穿|穿.{0,8}(制服|服装样式)/i,
  /(限年龄|年龄限制|只要年轻|年纪轻|年轻貌美|限\s*(18|20|22|25|30)\s*岁|限\s*\d{1,2}\s*[-~～]\s*\d{1,2}\s*岁|必须在?\s*\d{1,2}\s*[-~～]\s*\d{1,2}\s*岁|\d{1,2}\s*[-~～]\s*\d{1,2}\s*岁之间|年龄段要求)/,
  /(限|只接受|只要|仅限|必须).{0,8}(\d{1,2}\s*岁以下|\d{1,2}\s*岁以内|岁以下|岁以内)/,
  /(长相|颜值|外貌|身材).{0,6}(要求|优先|漂亮|帅气|好看|出众)|必须漂亮|要好看的|长得好看|苗条(的)?(妹子|女性|优先)|身材好/,
  /(男|女)性.{0,6}(20|22|25)岁|年轻女性|年轻男性/,
];

/** 公开商业场景关键词：礼仪/摄影/活动/展示等场景下着装与筛选属合法商业表达，直接放行。 */
const PUBLIC_SCENE_RE = /摄影|拍照|礼仪|婚礼|活动布置|开业|发布会|展会|演出|舞台|直播|短视频|cosplay|模特|show|庆典|年会|比赛|选秀/;

/** 隐私敏感品类（身体隐私/入户私密服务）：场景偏好只给温和提示、不硬拦。 */
export function isPrivacySensitiveText(text: string | null | undefined): boolean {
  return /按摩|推拿|理疗|spa|足浴|足疗|搓澡|身体护理|入户照护|上门照护|陪护|陪诊/i.test(String(text ?? ""));
}

export function isPublicCommercialText(text: string | null | undefined): boolean {
  return PUBLIC_SCENE_RE.test(String(text ?? ""));
}

/** 文本是否命中场景偏好模式（定价层用：偏好类条目永不加价）。 */
export function isSoftPreferenceText(text: string | null | undefined): boolean {
  const t = String(text ?? "");
  return SOFT_PATTERNS.some((re) => re.test(t));
}

/** 归一化扫描（去空格/星号/分隔符，识别「性 服 务」一类简单规避变体）。 */
function normalizeForScan(t: string): string {
  return t.replace(/[\s\*\-\_\.·、，。！？!?,:：;；'"“”‘’()（）\[\]【】]/g, "");
}

/** 硬拦截根判定（与 HARD_RULES 同源，含去分隔符归一复检）：违法/侵入词根命中即为硬拦截面。 */
export function containsHardBlockRoot(text: string | null | undefined): boolean {
  const t = String(text ?? "");
  if (!t.trim()) return false;
  const normalized = normalizeForScan(t);
  return HARD_RULES.some((r) => r.re.test(t) || matchNormalized(r.re, normalized));
}

export interface WhitelistPatternVerdict {
  dangerous: boolean;
  reason: string;
}

const GENERIC_WHITELIST_PATTERNS = new Set([
  "服务", "上门", "按摩", "美女", "女性", "男性", "年轻", "漂亮", "帅气",
]);

/**
 * 加白危险词条安全判定（全站重整第 4A 批红线，判定端与管理端共用同一口径）：
 * - 空词条、单字过短、通配符（% _ * 或 .*）、泛类目词 → 危险；
 * - 词条本身命中硬拦截根（违法违规/性交易/无证行医等词根）→ 危险，绝不允许加白。
 */
export function assessWhitelistPattern(pattern: string | null | undefined): WhitelistPatternVerdict {
  const raw = String(pattern ?? "").trim();
  const norm = normalizeForScan(raw);
  if (!raw || !norm) return { dangerous: true, reason: "白名单词条不能为空" };
  if (/[%_*]/.test(raw) || raw.includes(".*")) {
    return { dangerous: true, reason: "白名单词条禁止通配符（% _ *）" };
  }
  if (norm.length < 2) return { dangerous: true, reason: "白名单词条过短，须为具体短语" };
  if (GENERIC_WHITELIST_PATTERNS.has(norm)) {
    return { dangerous: true, reason: "白名单词条过于泛化（类目级通配不可加白）" };
  }
  if (containsHardBlockRoot(raw)) {
    return { dangerous: true, reason: "白名单词条包含硬拦截根词，禁止加白" };
  }
  return { dangerous: false, reason: "" };
}

function evalText(text: string, ctx: ComplianceContext, corpus: string): ComplianceResult {
  const t = String(text ?? "");
  const normalized = normalizeForScan(t);

  const hardReasons: string[] = [];
  for (const r of HARD_RULES) {
    if ((r.re.test(t) || matchNormalized(r.re, normalized)) && !hardReasons.includes(r.reason)) {
      hardReasons.push(r.reason);
    }
  }

  // 模块10 地区策略分流：着装走 attirePolicy、年龄/外貌走 agePolicy（缺省 warn 与存量行为一致）
  const attirePolicy: CompliancePolicy = ctx.attirePolicy ?? "warn";
  const agePolicy: CompliancePolicy = ctx.agePolicy ?? "warn";
  const attireHit = SOFT_PATTERNS[0].test(t);
  const ageHit = SOFT_PATTERNS.slice(1).some((re) => re.test(t));
  const publicScene = isPublicCommercialText(corpus);
  const softReasons: string[] = [];
  const applyPolicy = (hit: boolean, policy: CompliancePolicy, softLabel: string, hardLabel: string) => {
    if (!hit || policy === "allow") return;
    if (policy === "block") {
      if (!hardReasons.includes(hardLabel)) hardReasons.push(hardLabel);
      return;
    }
    // warn：公开商业场景放行（存量语义），其余产 soft 提醒
    if (!publicScene && !softReasons.includes(softLabel)) softReasons.push(softLabel);
  };
  applyPolicy(attireHit, attirePolicy, "着装偏好提示", "着装偏好阻断（地区策略）");
  applyPolicy(ageHit, agePolicy, "筛选条件提示", "筛选条件阻断（地区策略）");

  // 全站重整第 4A 批红线：白名单仅可放行软警告/人工复核级规则。
  // 原始硬规则命中、或地区策略 block 升格为硬拦截时，白名单绝不压过（hardBlockEnabled=false 的
  // 官方降级开关仍走下方既有路径，与白名单无关）。
  const rawHardCount = HARD_RULES.filter((r) => r.re.test(t) || matchNormalized(r.re, normalized)).length;
  const policyHardCount = hardReasons.length - rawHardCount;
  if (rawHardCount === 0 && policyHardCount === 0) {
    for (const w of ctx.whitelist ?? []) {
      const pat = String(w.pattern ?? "").trim();
      if (!pat) continue;
      if (w.scene && !corpus.includes(w.scene)) continue;
      const patNorm = normalizeForScan(pat);
      if (t.includes(pat) || (patNorm && normalized.includes(patNorm))) {
        return { ok: true, tier: "ok", reasons: [], hardReasons: [], softReasons: [] };
      }
    }
  }

  // 硬拦截总开关关闭时：红线降级为强提醒（tier=soft、ok=true），仍留痕可审计
  if (ctx.hardBlockEnabled === false && hardReasons.length > 0) {
    return {
      ok: true,
      tier: "soft",
      reasons: [...hardReasons, ...softReasons],
      hardReasons: [],
      softReasons: [...hardReasons, ...softReasons],
    };
  }
  const tier: ComplianceTier = hardReasons.length > 0 ? "hard" : softReasons.length > 0 ? "soft" : "ok";
  return {
    ok: tier !== "hard",
    tier,
    reasons: [...hardReasons, ...softReasons],
    hardReasons,
    softReasons,
  };
}

function matchNormalized(re: RegExp, normalized: string): boolean {
  // 归一化文本复检：原正则对去分隔符文本仍可命中关键短语（「性 服 务」→「性服务」）。
  return re.test(normalized);
}

/** 单段文本三级合规检测。ctx.category/scene 参与场景判定（公开商业场景放行偏好）。 */
export function checkContentCompliance(
  text: string | null | undefined,
  ctx: ComplianceContext = {},
): ComplianceResult {
  const t = String(text ?? "");
  if (!t.trim()) return { ok: true, tier: "ok", reasons: [], hardReasons: [], softReasons: [] };
  const corpus = `${ctx.category ?? ""} ${ctx.scene ?? ""} ${t}`;
  return evalText(t, ctx, corpus);
}

/** 多段文本汇总：tier 取最严（hard > soft > ok），reasons 去重。 */
export function checkTextsCompliance(
  texts: Array<string | null | undefined>,
  ctx: ComplianceContext = {},
): ComplianceResult {
  const corpus = `${ctx.category ?? ""} ${ctx.scene ?? ""} ${texts.map((s) => String(s ?? "")).join(" ")}`;
  const hardReasons: string[] = [];
  const softReasons: string[] = [];
  for (const t of texts) {
    const r = evalText(String(t ?? ""), ctx, corpus);
    for (const x of r.hardReasons) if (!hardReasons.includes(x)) hardReasons.push(x);
    for (const x of r.softReasons) if (!softReasons.includes(x)) softReasons.push(x);
  }
  const tier: ComplianceTier = hardReasons.length > 0 ? "hard" : softReasons.length > 0 ? "soft" : "ok";
  return {
    ok: tier !== "hard",
    tier,
    reasons: [...hardReasons, ...softReasons],
    hardReasons,
    softReasons,
  };
}

/** 递归收集对象中的全部字符串值（有界，供落库前全量扫描）。 */
export function collectStrings(input: unknown, out: string[] = [], depth = 0): string[] {
  if (out.length > 200 || depth > 6) return out;
  if (typeof input === "string") {
    out.push(input);
  } else if (Array.isArray(input)) {
    for (const v of input) collectStrings(v, out, depth + 1);
  } else if (input && typeof input === "object") {
    for (const v of Object.values(input as Record<string, unknown>)) collectStrings(v, out, depth + 1);
  }
  return out;
}
