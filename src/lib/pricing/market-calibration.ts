import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

/**
 * 模块9 历史真实成交校准：同类目近期已托管/已结算 contracts 金额样本
 * → P25/P50/P75 分位区间（纯函数 percentile + 服务端取样）。
 * 样本不足（<5）回 null（不校准，纯规则照常），样本充足时只做透明校准、绝不突破规则地板。
 */

export interface MarketCalibration {
  p25: number;
  p50: number;
  p75: number;
  n: number;
}

export const MARKET_MIN_SAMPLES = 5;

/** 纯函数：线性插值分位数（输入可乱序，内部排序；空数组回 null）。 */
export function percentileOf(sortedAsc: number[], q: number): number | null {
  if (sortedAsc.length === 0) return null;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.floor(q * sortedAsc.length)));
  return sortedAsc[idx];
}

export function summarizeMarket(amountsYuan: number[]): MarketCalibration | null {
  const clean = amountsYuan.filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (clean.length < MARKET_MIN_SAMPLES) return null;
  const p25 = percentileOf(clean, 0.25);
  const p50 = percentileOf(clean, 0.5);
  const p75 = percentileOf(clean, 0.75);
  if (p25 == null || p50 == null || p75 == null) return null;
  const r = (n: number) => Math.round(n * 100) / 100;
  return { p25: r(p25), p50: r(p50), p75: r(p75), n: clean.length };
}

const ESCAPE_LIKE = /[%_\\]/g;

/**
 * 按类目关键词取样：demands.title 含类目词 → contracts 已托管/结算金额。
 * 关键词缺失/样本不足回 null（调用方纯规则兜底）。
 */
export async function fetchMarketCalibration(
  svc: Svc,
  categoryText: string | null | undefined,
  now: Date = new Date(),
): Promise<MarketCalibration | null> {
  const keyword = String(categoryText ?? "").trim();
  if (!keyword) return null;
  const safe = keyword.replace(ESCAPE_LIKE, "");
  if (!safe) return null;
  const since = new Date(now.getTime() - 90 * 86400_000).toISOString();
  const { data: demands } = await svc
    .from("demands")
    .select("id")
    .ilike("title", `%${safe}%`)
    .gte("created_at", since)
    .limit(200);
  const demandIds = ((demands ?? []) as Array<{ id: string }>).map((d) => d.id);
  if (demandIds.length === 0) return null;
  const { data: contracts } = await svc
    .from("contracts")
    .select("amount")
    .in("demand_id", demandIds)
    .in("fund_status", ["HELD", "SETTLED", "COMPLETED"])
    .limit(300);
  const amounts = ((contracts ?? []) as Array<{ amount?: number | null }>).map((c) => Number(c.amount ?? 0));
  return summarizeMarket(amounts);
}
