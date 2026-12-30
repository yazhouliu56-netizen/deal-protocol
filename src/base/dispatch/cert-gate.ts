/**
 * 高风险持证门纯判定（全站重整第 5 批）：只有经审核的证照计为持证——
 * - 字符串形态 `ADMIN_APPROVED:<date>`（管理员审核 / AI 初审自动通过同标记）；
 * - 结构化对象 `verified === true`（对应 provider_qualifications.verified 同步形态）。
 * 普通用户自由文本（certificateNote 登记对象、待审上传图、任意图片字符串）一律不计，
 * 堵死「填一句话自封已认证」的绕过（旧 assign 仅判非空根因）。
 */
export function hasVerifiedCertification(certs: unknown): boolean {
  const items = Array.isArray(certs) ? certs : certs != null && certs !== "" ? [certs] : [];
  for (const item of items) {
    if (typeof item === "string") {
      if (item.startsWith("ADMIN_APPROVED:")) return true;
      continue;
    }
    if (item && typeof item === "object") {
      const o = item as Record<string, unknown>;
      if (o.verified === true) return true;
      if (typeof o.marker === "string" && o.marker.startsWith("ADMIN_APPROVED:")) return true;
      if (typeof o.status === "string" && o.status === "ADMIN_APPROVED") return true;
    }
  }
  return false;
}

/** 高敏（预审 high）且无已审核证照 → 接单/报价拦截。 */
export function isHighRiskCertBlocked(
  skillsRiskTier: string | null | undefined,
  certs: unknown,
): boolean {
  return skillsRiskTier === "high" && !hasVerifiedCertification(certs);
}
