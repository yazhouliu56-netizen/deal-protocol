/**
 * 实名门禁纯核（P2-b 只做实名）：FULL＝手机戳＋三要素件＋人脸件＋系统 approved，
 * 四者缺一不可。存量宽限期（至 2026-10-26）已结束，现行口径一律全门禁
 * （宽限判定保留仅作历史口径复算，不再实际放行新请求）。
 * Pure + unit-testable（nowMs 入参，零 DB/UI 依赖）。
 */

export interface VerificationProfile {
  verification_status?: string | null;
  phone_verified_at?: string | null;
  verification_id_number?: string | null;
  face_verified_at?: string | null;
  face_image_url?: string | null;
  created_at?: string | null;
}

/** 存量宽限期（2026-09-26 上线＋30 天，2026-10-26 已结束；过期后全量全门禁）。 */
export const VERIFICATION_GRACE_START_MS = Date.parse("2026-09-26T00:00:00+08:00");
export const VERIFICATION_GRACE_END_MS = Date.parse("2026-10-26T00:00:00+08:00");

export interface VerificationStage {
  /** 手机已验证（SMS 打戳）。 */
  phone: boolean;
  /** 身份证已提交（三要素件在库）。 */
  id: boolean;
  /** 人脸已通过（vendor/系统直写）。 */
  face: boolean;
  /** 系统终态 approved。 */
  approved: boolean;
}

/** 四件分项（缺哪补哪，wizard 进度条数据源）。 */
export function verificationStageOf(p: VerificationProfile): VerificationStage {
  return {
    phone: p.phone_verified_at != null,
    id: p.verification_id_number != null,
    face: p.face_verified_at != null,
    approved: p.verification_status === "approved",
  };
}

/** FULL（发单/接单同一口径）：四件齐。 */
export function isVerificationFull(p: VerificationProfile): boolean {
  const s = verificationStageOf(p);
  return s.phone && s.id && s.face && s.approved;
}

/**
 * 门禁判定：FULL 才放行；accountCreatedAt 缺席按新号处理（fail-closed）。
 * 存量宽限窗口（2026-10-26 前）已结束，graced 恒以时间窗判定，当前恒 false。
 */
export function checkVerificationGate(
  p: VerificationProfile,
  nowMs: number = Date.now(),
): { allowed: boolean; graced: boolean; missing: string[] } {
  const s = verificationStageOf(p);
  const missing: string[] = [];
  // 4A 黑话清零：缺失项直接输出通俗中文（该数组会拼进用户可见的拦截理由），禁止英文键名上屏。
  if (!s.phone) missing.push("手机号验证");
  if (!s.id) missing.push("身份证信息");
  if (!s.face) missing.push("人脸核验");
  if (!s.approved) missing.push("实名审核通过");
  if (missing.length === 0) return { allowed: true, graced: false, missing };
  const createdMs = p.created_at ? Date.parse(p.created_at) : NaN;
  if (
    Number.isFinite(createdMs) &&
    (createdMs as number) < VERIFICATION_GRACE_START_MS &&
    nowMs < VERIFICATION_GRACE_END_MS
  ) {
    return { allowed: true, graced: true, missing };
  }
  return { allowed: false, graced: false, missing };
}

// ---------- 身份证即时校验（前端内联红字 + 后端双保险共用纯函数） ----------

const ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
const ID_CHECK_CODES = "10X98765432";

/** 18 位身份证：格式 ^\d{17}[\dXx]$ + 校验码（GB 11643）。纯函数，不查库不调厂商。 */
export function validateIdCardNumber(raw: string | null | undefined): { valid: boolean; reason?: string } {
  const id = String(raw ?? "").trim().toUpperCase();
  if (!id) return { valid: false, reason: "请填写身份证号" };
  if (!/^\d{17}[\dX]$/.test(id)) return { valid: false, reason: "身份证号应为 18 位（末位可为 X）" };
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += Number(id[i]) * ID_WEIGHTS[i];
  if (ID_CHECK_CODES[sum % 11] !== id[17]) return { valid: false, reason: "身份证校验码不正确，请核对后重试" };
  return { valid: true };
}
