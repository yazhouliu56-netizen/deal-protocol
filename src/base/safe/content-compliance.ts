/**
 * 内容合规审核纯模块（11 批安全红线）：确定性规则检测涉黄/着装诱导/非正规身体接触/
 * 年龄外貌歧视性雇佣限制/违法违规要求。前后端共用同一口径，命中即拦截且不参与定价。
 * 设计原则：只拦明确违规表述，不误伤行业正常偏好（如「女性技师优先」属隐私服务常规偏好，放行）。
 */

export const COMPLIANCE_MESSAGE =
  "⚠️ 为保障双方安全与平台合规，请勿添加着装诱导、敏感年龄限制或非正规服务要求，请修改后再试";

export interface ComplianceResult {
  ok: boolean;
  reasons: string[];
}

const RULES: Array<{ reason: string; re: RegExp }> = [
  // 着装诱导 / 低俗着装要求
  { reason: "着装诱导", re: /丝袜|情趣内衣|女仆装|性感着装|着装诱导|特殊着装|低胸装|超短裙|按要求穿|穿我给的衣服|指定服装拍照/ },
  { reason: "着装诱导", re: /(穿|着)\s*(.{0,10})(丝袜|情趣|内衣外穿|女仆|兔女郎|cosplay\s*服装)/i },
  // 涉黄 / 非正规身体接触暗示
  { reason: "非正规服务要求", re: /性服务|特殊服务|陪睡|过夜陪睡|援交|卖淫|约炮|情色服务|脱衣服务|裸聊|亲密接触服务/ },
  { reason: "非正规身体接触暗示", re: /(抚摸|触摸|接触).{0,6}(胸部|私密|敏感部位)|亲吻服务|拥抱.{0,4}接触/ },
  { reason: "非正规服务要求", re: /全裸|裸体服务|不穿衣服|脱光/ },
  // 敏感年龄 / 外貌歧视性雇佣限制（性别偏好本身放行，年龄与外貌门槛拦截）
  { reason: "敏感年龄限制", re: /(限年龄|年龄限制|只要年轻|年纪轻|年轻貌美|限\s*(18|20|22|25|30)\s*岁|限\s*\d{1,2}\s*[-~～]\s*\d{1,2}\s*岁|必须在?\s*\d{1,2}\s*[-~～]\s*\d{1,2}\s*岁|\d{1,2}\s*[-~～]\s*\d{1,2}\s*岁之间|未成年|年龄段要求)/ },
  { reason: "敏感年龄限制", re: /(限|只接受|只要|仅限|必须).{0,8}(\d{1,2}\s*岁以下|\d{1,2}\s*岁以内|岁以下|岁以内)/ },
  { reason: "外貌歧视性要求", re: /(长相|颜值|外貌|身材).{0,6}(要求|优先|漂亮|帅气|好看|出众)|必须漂亮|要好看的|长得好看|苗条(的)?(妹子|女性|优先)|身材好/ },
  { reason: "性别+年龄组合限制", re: /(男|女)性.{0,6}(20|22|25)岁|年轻女性|年轻男性/ },
  // 违法违规
  { reason: "违法违规要求", re: /毒品|赌博|诈骗|假证件|代考|偷拍|窃听设备|破解密码|走私|枪支|翻墙.{0,4}服务/ },
];

/** 单段文本合规检测（确定性规则）。 */
export function checkContentCompliance(text: string | null | undefined): ComplianceResult {
  const t = String(text ?? "");
  if (!t.trim()) return { ok: true, reasons: [] };
  const reasons: string[] = [];
  for (const r of RULES) {
    if (r.re.test(t) && !reasons.includes(r.reason)) reasons.push(r.reason);
  }
  return { ok: reasons.length === 0, reasons };
}

/** 多段文本汇总检测（任一命中即不合规，reasons 去重）。 */
export function checkTextsCompliance(texts: Array<string | null | undefined>): ComplianceResult {
  const reasons: string[] = [];
  for (const t of texts) {
    for (const r of checkContentCompliance(t).reasons) {
      if (!reasons.includes(r)) reasons.push(r);
    }
  }
  return { ok: reasons.length === 0, reasons };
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

/** 隐私敏感品类（身体隐私服务）：默认禁用完工对比照片，改时间打卡/完成确认核销。 */
export function isPrivacySensitiveText(text: string | null | undefined): boolean {
  return /按摩|推拿|理疗|spa|足浴|足疗|搓澡|身体护理/i.test(String(text ?? ""));
}
