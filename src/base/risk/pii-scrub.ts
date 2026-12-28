/**
 * 入模前 PII 强脱敏（宪法 #8 隐私血液）：纯确定性函数，网关/提示词拼装统一调用，
 * 绝不把真实姓名、手机号、身份证号、精确门牌原样发送给外部模型供应商。
 * - 姓名：已知姓名精确替换（调用方传入）+ 标签值/自述句式规则（需求方：X / 我叫 X）；
 * - 手机号/身份证：整段占位符（非部分掩码）；
 * - 门牌：剥离楼栋/单元/室/户/座/塔号/房号，仅保留行政区/商圈/街道层级描述；
 * - 微信/QQ/邮箱/外链：复用 contact-leak 既有脱敏；
 * - 库外落库展示仍用原文（脱敏只作用于入模文本，与存储/展示面隔离）。
 * 降级：非字符串输入回空串，异常回原文（绝不抛）。
 */

import { maskContactLeaks } from "./contact-leak";

const ID_CARD_RE = /(?<!\d)\d{17}[\dXx](?!\d)|(?<!\d)\d{15}(?!\d)/g;
const PHONE_RE = /(?<!\d)1[3-9]\d[-\s]?\d{4}[-\s]?\d{4}(?!\d)/g;
const LABELED_NAME_RE =
  /(需求方|服务方|购买方|出售方|付款方|收款方|客户|师傅|技师|联系人|对方|本人|姓名|用户姓名|对方姓名|名称)\s*[:：]\s*([^\s,，;；。\n：:]{1,30})/g;
const SELF_NAME_RE = /(我叫|我是|本人姓名是|本人是|叫我)\s*([一-龥·]{2,4})/g;
const SELF_NAME_STOPWORDS = new Set([
  "客户", "用户", "师傅", "服务方", "需求方", "买家", "卖家", "本人", "学生", "老师",
  "工人", "居民", "长辈", "老人", "孩子", "家长", "朋友", "同事", "房东", "租客",
  "想找", "需要", "请问", "来自", "住在", "来找", "要找", "在找", "的", "一个",
]);

/** 门牌剥离子规则（作用于地址值本身）：只留区/商圈/街道，去楼栋门牌。 */
function stripDoorNumbers(value: string): string {
  let out = value;
  out = out.replace(/第?\d+\s*(?:号楼|栋|幢|单元|室|户|楼层)/g, "");
  out = out.replace(/\d+\s*号院/g, "");
  out = out.replace(/([\u4e00-\u9fa5]{2,12}(?:路|街|大道|巷|胡同|里))\s*\d+\s*号/g, "$1");
  out = out.replace(/(?:[A-Za-z]\d*|\d+)\s*座/g, "");
  out = out.replace(/\b[TtBb]\d+\b/g, "");
  out = out.replace(/[\s,，;；-]*\d{3,5}\s*$/, "");
  out = out.replace(/\s{2,}/g, " ").replace(/[\s,，;；\-—]+$/g, "").trim();
  return out;
}

/** 地址值 → 商圈/区位描述（例：望京SOHO T2 1508 → 望京SOHO；含门牌长串 → 留街道区县）。 */
export function maskAddressToDistrict(value: unknown): string {
  if (typeof value !== "string") return "";
  const v = value.trim().replace(/```/g, "");
  if (!v) return "";
  return stripDoorNumbers(v);
}

const LABELED_ADDRESS_RE =
  /(精确地址|详细地址|家庭地址|住址|地址|门牌号|房号)(?:（[^）]*）)?\s*[:：]\s*([^\n,，;；。]{1,60})/g;

export interface ScrubKnownReplacement {
  value: string;
  placeholder: string;
}

/** 已知真实信息精确替换 + 规则脱敏（姓名标签/自述、身份证、手机号、门牌、联系方式）。 */
export function scrubPiiForModel(text: unknown, known?: ScrubKnownReplacement[]): string {
  if (typeof text !== "string" || text === "") return typeof text === "string" ? text : "";
  try {
    let out = text;
    for (const r of known ?? []) {
      const v = (r.value ?? "").trim();
      if (v.length >= 2 && r.placeholder) out = out.split(v).join(r.placeholder);
    }
    out = out.replace(LABELED_ADDRESS_RE, (_m, label: string, val: string) => {
      const district = maskAddressToDistrict(val);
      return `${label}：${district || "[详细门牌已脱敏]"}`;
    });
    out = out.replace(ID_CARD_RE, "[身份证已脱敏]");
    out = out.replace(PHONE_RE, "[手机号已脱敏]");
    out = out.replace(LABELED_NAME_RE, (m, label: string, val: string) =>
      /^(甲方|乙方|\[已脱敏)/.test(val) ? m : `${label}：[已脱敏称谓]`,
    );
    out = out.replace(SELF_NAME_RE, (m, verb: string, name: string) =>
      SELF_NAME_STOPWORDS.has(name) ? m : `${verb}[已脱敏称谓]`,
    );
    out = out.replace(/第?\d+\s*(?:号楼|栋|幢|单元|室|户)/g, "[详细门牌已脱敏]");
    out = out.replace(/\d+\s*号院/g, "[详细门牌已脱敏]");
    out = out.replace(/(?:[A-Za-z]\d*|\d+)\s*座/g, "[详细门牌已脱敏]");
    out = maskContactLeaks(out);
    return out;
  } catch {
    return text;
  }
}
