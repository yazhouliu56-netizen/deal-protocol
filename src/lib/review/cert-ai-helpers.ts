/**
 * 第2-3B刀 共用证件核验工具（自 admin/review/ai-check 原样纯抽出，行为不变）：
 * 姓名本地比对归一、有效期解析、本地过期判定、证书图片提取。
 * 供管理端 AI 初审与服务方电子无犯罪证明自助核验共用；纯函数、无 IO。
 */

/** 姓名本地比对归一：去空白与常见连接符后等值（仅服务端内存比对，绝不入模/落日志）。 */
export function normalizeName(v: unknown): string {
  return typeof v === "string" ? v.replace(/[\s·・.]/g, "") : "";
}

/** 有效期解析：支持 YYYY-MM-DD / YYYY年M月D日 / YYYY/MM/DD；解析不到返回 null（视为未证实）。 */
export function parseCertExpiryDate(raw: unknown): Date | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const m = raw.match(/(\d{4})\D(\d{1,2})\D(\d{1,2})/);
  if (!m) return null;
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  if (!Number.isFinite(y) || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return Number.isFinite(dt.getTime()) ? dt : null;
}

export function isExpiredLocal(expiry: Date | null, now = new Date()): boolean {
  if (!expiry) return false;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return expiry.getTime() < today;
}

export function extractImages(raw: unknown): string[] {
  const out: string[] = [];
  const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const it of items) {
    if (typeof it === "string") {
      if (it.startsWith("http") || it.startsWith("data:image/")) out.push(it);
    } else if (it && typeof it === "object") {
      const o = it as Record<string, unknown>;
      const img = [o.image, o.url, o.dataUrl].find(
        (v): v is string => typeof v === "string" && (v.startsWith("http") || v.startsWith("data:image/")),
      );
      if (img) out.push(img);
    }
  }
  return out.slice(0, 3);
}
