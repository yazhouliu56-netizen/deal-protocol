import type { SupabaseClient } from "@supabase/supabase-js";
import { buildMarketHint, synthesizeMarket } from "@/lib/feedback/core";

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
  /** 批19A 实时市场参考价 P市场（已含流拍校正的上调；缺省由消费方回落 p50）。 */
  marketYuan?: number;
  /** 批19A 流拍率校正系数（高流拍时 1.1=上调 10%，否则 1）。 */
  flowUplift?: number;
  /** 批19A 市场锚来源：真实成交样本 / 服务者期望时薪聚合（冷启动）；批21 增城市行情合成兜底。 */
  source?: "contracts" | "hourly_expectations" | "synthesized";
  /** 批19A 期望时薪聚合中位数（同城同类目去极值口径；仅 hourly 来源时有值）。 */
  hourlyMedian?: number | null;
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

export interface WeightedSample {
  amount: number;
  ageDays: number;
}

/** 时间衰减权重：近 7 天样本权重 ×2，高于 8–30 天（呼应实时市场滚动窗口）。 */
export function decayWeightForAge(ageDays: number): number {
  if (!Number.isFinite(ageDays) || ageDays < 0) return 1;
  return ageDays <= 7 ? 2 : 1;
}

/** 加权分位数（线性累计权重口径；样本不足由调用方门控）。 */
export function weightedPercentileOf(samples: WeightedSample[], q: number): number | null {
  const clean = samples
    .filter((s) => Number.isFinite(s.amount) && s.amount > 0)
    .map((s) => ({ amount: s.amount, w: decayWeightForAge(s.ageDays) }))
    .sort((a, b) => a.amount - b.amount);
  if (clean.length === 0) return null;
  const totalW = clean.reduce((s, x) => s + x.w, 0);
  const threshold = Math.min(1, Math.max(0, q)) * totalW;
  let acc = 0;
  for (const x of clean) {
    acc += x.w;
    if (acc >= threshold) return x.amount;
  }
  return clean[clean.length - 1].amount;
}

/** 去极值中位数：n≥10 时两端各去 10% 再取中位（时薪期望冷启动锚）。 */
export function trimmedMedian(values: number[]): number | null {
  const clean = values.filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (clean.length === 0) return null;
  const trim = clean.length >= 10 ? Math.floor(clean.length * 0.1) : 0;
  const cut = clean.slice(trim, clean.length - trim || undefined);
  const mid = Math.floor(cut.length / 2);
  return cut.length % 2 === 1 ? cut[mid] : (cut[mid - 1] + cut[mid]) / 2;
}

/** 流拍率校正：近 14 天同类目流拍占比 ≥40%（且总量 ≥5）→ 参考基准温和上调 +10%。 */
export function flowUpliftFor(total: number, unmatched: number): number {
  if (total < 5 || unmatched < 0) return 1;
  return unmatched / total >= 0.4 ? 1.1 : 1;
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
  return fetchMarketReference(svc, categoryText, now);
}

/**
 * 批19A 实时市场参考价（时间衰减滚动窗口）：
 * 1) 近 30 天真实已托管/已结算 contracts（近 7 天权重 ×2）→ 加权中位 P市场（样本 ≥5）；
 * 2) 无成交样本时回落供给侧冷启动锚：同城同品类服务者 expected_hourly_yuan 去极值中位数（人数 ≥3，只出聚合）；
 * 3) 近 14 天同类目流拍率 ≥40% → P市场 ×1.1 温和上调（高流拍=市场价偏低信号）。
 * 类目匹配沿既有口径：demands.title 含类目词；时薪锚按 profiles.skills 文本互含。
 */
export async function fetchMarketReference(
  svc: Svc,
  categoryText: string | null | undefined,
  now: Date = new Date(),
): Promise<MarketCalibration | null> {
  const keyword = String(categoryText ?? "").trim();
  if (!keyword) return null;
  const safe = keyword.replace(ESCAPE_LIKE, "");
  if (!safe) return null;
  const nowMs = now.getTime();
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const since30 = new Date(nowMs - 30 * 86400_000).toISOString();
  const since14 = new Date(nowMs - 14 * 86400_000).toISOString();

  const { data: demands30 } = await svc
    .from("demands")
    .select("id")
    .ilike("title", `%${safe}%`)
    .gte("created_at", since30)
    .limit(500);
  const demandIds = ((demands30 ?? []) as Array<{ id: string }>).map((d) => d.id);

  let contractSamples: WeightedSample[] = [];
  if (demandIds.length > 0) {
    const { data: contracts } = await svc
      .from("contracts")
      .select("amount, created_at")
      .in("demand_id", demandIds)
      .in("fund_status", ["HELD", "SETTLED", "COMPLETED"])
      .limit(500);
    contractSamples = ((contracts ?? []) as Array<{ amount?: number | null; created_at?: string | null }>)
      .map((c) => ({
        amount: Number(c.amount ?? 0),
        ageDays: c.created_at ? Math.max(0, (nowMs - Date.parse(c.created_at)) / 86400_000) : 30,
      }))
      .filter((s) => s.amount > 0 && s.ageDays <= 30);
  }

  // 流拍率（近 14 天）：CANCELLED 且无托管合同者计流拍
  let flowUplift = 1;
  try {
    const { data: demands14 } = await svc
      .from("demands")
      .select("id, status")
      .ilike("title", `%${safe}%`)
      .gte("created_at", since14)
      .limit(500);
    const rows14 = (demands14 ?? []) as Array<{ id: string; status: string | null }>;
    if (rows14.length >= 5) {
      const ids14 = rows14.map((d) => d.id);
      const { data: hosted } = await svc
        .from("contracts")
        .select("demand_id")
        .in("demand_id", ids14)
        .in("fund_status", ["HELD", "SETTLED", "COMPLETED"])
        .limit(500);
      const hostedSet = new Set(((hosted ?? []) as Array<{ demand_id: string | null }>).map((h) => h.demand_id));
      const unmatched = rows14.filter((d) => d.status === "CANCELLED" && !hostedSet.has(d.id)).length;
      flowUplift = flowUpliftFor(rows14.length, unmatched);
    }
  } catch {
    flowUplift = 1;
  }

  if (contractSamples.length >= MARKET_MIN_SAMPLES) {
    const p25 = weightedPercentileOf(contractSamples, 0.25);
    const p50 = weightedPercentileOf(contractSamples, 0.5);
    const p75 = weightedPercentileOf(contractSamples, 0.75);
    if (p25 != null && p50 != null && p75 != null) {
      return {
        p25: r2(p25),
        p50: r2(p50),
        p75: r2(p75),
        n: contractSamples.length,
        marketYuan: r2(p50 * flowUplift),
        flowUplift,
        source: "contracts",
        hourlyMedian: null,
      };
    }
  }

  // 冷启动供给侧锚：期望时薪去极值中位数（只聚合数字，绝不下发单人值）
  try {
    const { data: hourlyRows } = await svc
      .from("profiles")
      .select("expected_hourly_yuan, skills")
      .not("expected_hourly_yuan", "is", null)
      .limit(500);
    const kw = safe.toLowerCase();
    const expectations = ((hourlyRows ?? []) as Array<{ expected_hourly_yuan: number | null; skills: unknown }>)
      .filter((r) => {
        const skillsText = (Array.isArray(r.skills) ? r.skills.join(" ") : String(r.skills ?? "")).toLowerCase();
        return skillsText.includes(kw) || kw.includes(skillsText.trim()) && skillsText.trim().length >= 2;
      })
      .map((r) => Number(r.expected_hourly_yuan ?? 0))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (expectations.length >= 3) {
      const median = trimmedMedian(expectations);
      if (median != null) {
        const sorted = [...expectations].sort((a, b) => a - b);
        return {
          p25: r2(percentileOf(sorted, 0.25) ?? median),
          p50: r2(median),
          p75: r2(percentileOf(sorted, 0.75) ?? median),
          n: expectations.length,
          marketYuan: r2(median * flowUplift),
          flowUplift,
          source: "hourly_expectations",
          hourlyMedian: r2(median),
        };
      }
    }
  } catch {
    /* 期望列缺席/查询失败：本轮无市场锚，纯规则照常（#10） */
  }
  return null;
}

/**
 * 批21 全自动城市行情：真实样本/期望时薪锚都不足时，按城市能级 + 类目时薪常识自动合成参考行情
 * （零人工录表）。既有 fetchMarketReference 契约不变（样本不足仍回 null），发单估价走本入口。
 */
export async function fetchMarketReferenceAuto(
  svc: Svc,
  categoryText: string | null | undefined,
  opts: { cityTier?: string | null; cityName?: string | null; now?: Date } = {},
): Promise<MarketCalibration | null> {
  const real = await fetchMarketReference(svc, categoryText, opts.now ?? new Date());
  if (real) return real;
  const keyword = String(categoryText ?? "").trim();
  if (!keyword) return null;
  const syn = synthesizeMarket({ categoryText: keyword, cityTier: opts.cityTier, cityName: opts.cityName });
  return {
    p25: syn.p25,
    p50: syn.p50,
    p75: syn.p75,
    n: 0,
    marketYuan: syn.marketYuan,
    flowUplift: 1,
    source: "synthesized",
    hourlyMedian: syn.hourlyMedian,
  };
}

export { buildMarketHint };
