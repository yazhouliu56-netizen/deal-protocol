/**
 * 批19A 赏罚分明平衡机制（严守批15 信息迷雾：以下判定全部在批次层内部完成，
 * 不暴露单笔评价、不到合同页、不进对外 DTO）：
 * - 正向：本批三维均值全优（守时/专业/整洁 ≥4.8）且近期无客观违约/拒保 → 平台从抽佣中让利返佣激励；
 * - 治理：近 5 笔真实评价中礼仪/整洁低分（专业或整洁 <3）≥2 次 → 内部降权，
 *   置 service_promise_required，须在技能页完成规范确认后恢复高权重派单（matcher 乘子 0.5）。
 */
export const QUALITY_BONUS_DIM_THRESHOLD = 4.8;
export const QUALITY_BONUS_DEFAULT_RATE = 0.02;
export const SERVICE_PROMISE_WINDOW = 5;
export const SERVICE_PROMISE_LOW_THRESHOLD = 3;
export const SERVICE_PROMISE_LOW_COUNT = 2;

export interface ReviewDimsSnapshot {
  avgPunctuality: number | null;
  avgProfessionalism: number | null;
  avgCleanliness: number | null;
}

/** 三维全优门（任一维度无数据不达标——缺数据不发钱，保守口径）。 */
export function meetsQualityBonus(dims: ReviewDimsSnapshot, recentBreachCount: number): boolean {
  if (recentBreachCount > 0) return false;
  const vals = [dims.avgPunctuality, dims.avgProfessionalism, dims.avgCleanliness];
  return vals.every((v) => typeof v === "number" && Number.isFinite(v) && v >= QUALITY_BONUS_DIM_THRESHOLD);
}

/** 返佣金额（元，两位小数）：本批合同成交额汇总 × qualityBonusRate，钳制 0..10%。 */
export function computeQualityBonusYuan(contractAmountsYuan: number[], rate: number = QUALITY_BONUS_DEFAULT_RATE): number {
  const r = Number.isFinite(rate) ? Math.min(0.1, Math.max(0, rate)) : QUALITY_BONUS_DEFAULT_RATE;
  const base = contractAmountsYuan.reduce((s, a) => s + (Number.isFinite(a) && a > 0 ? a : 0), 0);
  return Math.round(base * r * 100) / 100;
}

export interface DimensionRow {
  rating_professionalism?: number | null;
  rating_cleanliness?: number | null;
}

/** 礼仪/整洁低分计数：专业技能或规范整洁 <3 的评价行数（行级去重，一行多项低只计 1）。 */
export function countLowAttitudeReviews(rows: DimensionRow[]): number {
  let n = 0;
  for (const r of rows) {
    const low =
      (typeof r.rating_professionalism === "number" && r.rating_professionalism < SERVICE_PROMISE_LOW_THRESHOLD) ||
      (typeof r.rating_cleanliness === "number" && r.rating_cleanliness < SERVICE_PROMISE_LOW_THRESHOLD);
    if (low) n += 1;
  }
  return n;
}

/** 是否触发规范承诺门：最近窗口内低分行 ≥2（窗口由调用方切好近 5 笔）。 */
export function shouldRequireServicePromise(recentRowsNewestFirst: DimensionRow[]): boolean {
  const windowRows = recentRowsNewestFirst.slice(0, SERVICE_PROMISE_WINDOW);
  return countLowAttitudeReviews(windowRows) >= SERVICE_PROMISE_LOW_COUNT;
}

/** matcher 降权乘子：承诺待确认期 0.5（不禁单，只降高权重曝光）。 */
export function servicePromiseFactor(required: boolean | null | undefined): number {
  return required === true ? 0.5 : 1;
}
