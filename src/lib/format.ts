/**
 * 全站共享格式化原语（批14 收编金钱/日期手写内联）：
 * - 金额恒 ¥ + 两位小数（与现行 `¥{n.toFixed(2)}` 显示逐字一致，仅收敛写法）；
 * - 日期沿用既有 `toLocaleString("zh-CN", { hour12: false })` 口径；
 * - 非法/空值统一回落 "—"（列表占位与现行 "—" 一致）。
 */
export function formatYuan(amount: number | string | null | undefined): string {
  const n = typeof amount === "string" ? Number(amount) : amount;
  if (typeof n !== "number" || !Number.isFinite(n)) return "¥0.00";
  return `¥${n.toFixed(2)}`;
}

function toDate(v: string | number | Date | null | undefined): Date | null {
  if (v == null || v === "") return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
}

/** 完整日期时间（zh-CN，24 小时制，如 2026/09/01 12:00:00）。 */
export function formatDateTime(v: string | number | Date | null | undefined): string {
  const d = toDate(v);
  return d ? d.toLocaleString("zh-CN", { hour12: false }) : "—";
}

/** 短日期（zh-CN，如 09/01）。 */
export function formatShortDate(v: string | number | Date | null | undefined): string {
  const d = toDate(v);
  return d ? d.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" }) : "—";
}

/** 带年月日短日期（07月23日），空值回落 "—"。 */
export function formatMonthDay(v: string | number | Date | null | undefined): string {
  const d = toDate(v);
  return d ? d.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" }) : "—";
}
