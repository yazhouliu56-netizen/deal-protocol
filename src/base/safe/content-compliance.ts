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

export interface ComplianceContext {
  category?: string | null;
  scene?: string | null;
  region?: string | null;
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

function evalText(text: string, ctx: ComplianceContext, corpus: string): ComplianceResult {
  const t = String(text ?? "");
  const hardReasons: string[] = [];
  const normalized = normalizeForScan(t);
  for (const r of HARD_RULES) {
    if ((r.re.test(t) || matchNormalized(r.re, normalized)) && !hardReasons.includes(r.reason)) {
      hardReasons.push(r.reason);
    }
  }
  const softReasons: string[] = [];
  if (isSoftPreferenceText(t)) {
    // 公开商业场景（语料含摄影/礼仪/活动等）→ 偏好合法，直接放行，不产 soft。
    if (!isPublicCommercialText(corpus)) {
      softReasons.push(
        /丝袜|情趣|女仆|兔女郎|性感着装|着装|服装|cosplay|超短裙|低胸/i.test(t)
          ? "着装偏好提示"
          : "筛选条件提示",
      );
    }
  }
  void ctx;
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
