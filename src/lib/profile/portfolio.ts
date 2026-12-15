/**
 * 批18 装备清单与作品案例清洗（纯函数）：上限/去重/截断/形态白名单。
 * 文案合规校验在路由层另行过三级合规（此处只做结构清洗）。
 */
export const GEAR_MAX_ITEMS = 10;
export const PORTFOLIO_MAX_ITEMS = 6;

export function cleanGearList(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of input) {
    if (typeof v !== "string") continue;
    const s = v.trim().slice(0, 30);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= GEAR_MAX_ITEMS) break;
  }
  return out;
}

export interface PortfolioItem {
  url: string;
  caption: string;
}

export function cleanPortfolioItems(input: unknown): PortfolioItem[] {
  if (!Array.isArray(input)) return [];
  const out: PortfolioItem[] = [];
  for (const v of input) {
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    const url = typeof o.url === "string" ? o.url.trim() : "";
    if (!url || url.length > 2_000_000) continue;
    if (!url.startsWith("data:image/") && !url.startsWith("https://")) continue;
    out.push({ url, caption: typeof o.caption === "string" ? o.caption.trim().slice(0, 60) : "" });
    if (out.length >= PORTFOLIO_MAX_ITEMS) break;
  }
  return out;
}

/** 三维分项归一（1–5 整数，非法回 null 表示未填）。 */
export function cleanDimensionRating(input: unknown): number | null {
  const n = Number(input);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}

/** 三维均值聚合（只对有值行求均，保留 1 位小数；全空回 null）。 */
export function averageDimension(values: Array<number | null | undefined>): number | null {
  const nums = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (nums.length === 0) return null;
  return Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 10) / 10;
}
