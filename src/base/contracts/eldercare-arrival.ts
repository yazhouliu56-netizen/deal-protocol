/**
 * 高龄陪伴/陪诊“到场健康初态互认”纯核（第 5 刀）：
 * - 分类只认既有陪诊/照护类标识（publish-draft「看护陪诊」场景词表同源 + 适老/高龄陪伴表述；
 *   第4B刀补养老陪伴标准名与 elder_companion id、就医陪诊/陪同看病新词互认）；
 *   弹药侧 companion-v1 实为「陪玩交友」，绝不纳入，避免误伤非陪诊订单。
 * - 门禁判定纯函数：仅 ARRIVED/STARTED 两个到场推进点拦截；已有互认记录（terms）或本次勾选任一成立即放行。
 * 本文件无 IO、无框架依赖（base 纯核）。
 */

export const ELDERCARE_HEALTH_CONFIRM_TEXT = "已当面确认长辈此刻意识清醒、行动平稳（非侵入性健康初态互认）";

export const ELDERCARE_HEALTH_REQUIRED_MESSAGE =
  "请先勾选「已当面确认长辈此刻意识清醒、行动平稳」完成初态互认，再确认到场/开工。";

export interface EldercareOrderSignals {
  title?: string | null;
  category?: string | null;
  ammoId?: string | null;
  scene?: string | null;
  /** 补充信号文本（如 category_fields 的 scene/categoryLabel 等白名单字段拼接）。 */
  texts?: Array<string | null | undefined>;
}

const ELDERCARE_TEXT_PATTERNS: RegExp[] = [
  /陪诊/,
  /陪护/,
  /看护/,
  /护工/,
  /照护/,
  /病人陪护/,
  /医院陪护/,
  /陪老人/,
  /陪长辈/,
  /适老/,
  /高龄陪伴/,
  /老人陪伴/,
  /陪伴就医/,
  /就医陪同/,
  /陪同就医/,
  /陪同看病/,
  /陪护就医/,
  // 第4B刀：养老陪伴标准名（居家轻养老陪伴/养老陪伴）与就医陪诊新词（陪诊子串已含，显式固化防词表漂移）
  /养老陪伴/,
  /就医陪诊/,
];

const ELDERCARE_ID_PATTERN = /eldercare|elder-care|elder_companion|elder-companion|medical-escort|hospital-escort|escort-medical/i;

/** 是否高龄陪伴/陪诊类订单（标题/类目/弹药 id/场景任一命中）。 */
export function isEldercareCompanionOrder(signals: EldercareOrderSignals): boolean {
  const parts = [signals.title, signals.category, signals.ammoId, signals.scene, ...(signals.texts ?? [])]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  if (parts.length === 0) return false;
  const joined = parts.join(" ");
  if (ELDERCARE_ID_PATTERN.test(joined)) return true;
  return ELDERCARE_TEXT_PATTERNS.some((re) => re.test(joined));
}

export interface EldercareArrivalGateInput {
  isEldercare: boolean;
  /** 本次推进的目标状态（demands.status 目标值）。 */
  nextStatus: string;
  /** 本次请求是否携带已勾选互认（body.eldercareHealthConfirmed === true）。 */
  confirmedByBody: boolean;
  /** terms 中既有互认记录时间戳（历史已确认则本次免重复勾选）。 */
  existingConfirmedAt?: string | null;
}

export interface EldercareArrivalGateDecision {
  allowed: boolean;
  /** allowed=false 时的业务错误码（调用方据此回中文提示）。 */
  code: "ELDERCARE_HEALTH_CONFIRM_REQUIRED" | null;
}

/**
 * 到场初态互认门禁（纯判定）：
 * - 非陪诊订单、或非 ARRIVED/STARTED 推进 → 直接放行；
 * - 陪诊订单在到场/开工推进点：本次已勾选或已有互认记录 → 放行；两者皆无 → 拦截要求先勾选。
 */
export function evaluateEldercareArrivalGate(input: EldercareArrivalGateInput): EldercareArrivalGateDecision {
  if (!input.isEldercare) return { allowed: true, code: null };
  if (input.nextStatus !== "ARRIVED" && input.nextStatus !== "STARTED") return { allowed: true, code: null };
  if (input.confirmedByBody) return { allowed: true, code: null };
  if (typeof input.existingConfirmedAt === "string" && input.existingConfirmedAt.trim()) {
    return { allowed: true, code: null };
  }
  return { allowed: false, code: "ELDERCARE_HEALTH_CONFIRM_REQUIRED" };
}

/** 现场照 URL sanitize：仅放行 http(s) 且长度有界的字符串，其余返回 null（留痕 payload 只存 URL）。 */
export function sanitizeArrivalPhotoUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!/^https?:\/\//i.test(t)) return null;
  if (t.length > 500) return null;
  return t;
}
