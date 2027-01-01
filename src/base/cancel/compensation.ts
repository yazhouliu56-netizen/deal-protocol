/**
 * 取消补偿纯核（P6 · 用户裁决 2026-09-18；第4A刀补封顶）。
 *
 * 公式：冷静期 3 分钟内免费；否则补偿 = 预估到达分钟 × 城市小时基准 / 60
 * （已到达 ×2，含往返路费；未到达 ×1）。第4A刀封顶：单笔 ≤¥200，且传入预算时 ≤预算 50%；
 * etaMin 钳制至 240 分钟内（防极端参数算出天价）。
 * ETA 为平台快照（防师傅虚报拖延），签到以状态机 ARRIVED+ 为准。
 *
 * Pure + unit-testable.
 */

export const CANCEL_COOLDOWN_MS = 3 * 60_000;
/** 第4A刀：单笔补偿绝对上限（元）。 */
export const COMPENSATION_CAP_YUAN = 200;
/** 第4A刀：etaMin 钳制上限（分钟）。 */
export const COMPENSATION_ETA_CAP_MINUTES = 240;

export interface CompensationInput {
  /** 接单时刻 ms。 */
  assignedAtMs: number;
  /** 取消时刻 ms。 */
  cancelAtMs: number;
  /** 平台预估到达（分钟，快照）。 */
  etaMin: number;
  /** 城市小时基准（元/小时）。 */
  hourlyRate: number;
  /** 是否已到达（状态 ARRIVED+）。 */
  arrived: boolean;
  /** 第4A刀：原需求/预算金额（元）；传入时补偿再封顶至其 50%。 */
  budgetYuan?: number | null;
}

export interface CompensationResult {
  /** 冷静期内免费。 */
  free: boolean;
  /** 补偿金额（元，2 位）。 */
  amount: number;
}

export function computeCompensation(input: CompensationInput): CompensationResult {
  const { assignedAtMs, cancelAtMs, etaMin, hourlyRate, arrived, budgetYuan } = input;
  if (
    !Number.isFinite(assignedAtMs) ||
    !Number.isFinite(cancelAtMs) ||
    cancelAtMs < assignedAtMs
  ) {
    throw new Error("INVALID_TIME: 取消时间非法");
  }
  if (!Number.isFinite(etaMin) || etaMin < 0) {
    throw new Error("INVALID_ETA: 预估到达时间非法");
  }
  if (!Number.isFinite(hourlyRate) || hourlyRate < 0) {
    throw new Error("INVALID_RATE: 基准费率非法");
  }
  if (cancelAtMs - assignedAtMs <= CANCEL_COOLDOWN_MS) {
    return { free: true, amount: 0 };
  }
  const etaClamped = Math.max(0, Math.min(etaMin, COMPENSATION_ETA_CAP_MINUTES));
  const base = (etaClamped * hourlyRate) / 60;
  const raw = Math.round(base * (arrived ? 2 : 1) * 100) / 100;
  let amount = Math.min(raw, COMPENSATION_CAP_YUAN);
  if (typeof budgetYuan === "number" && Number.isFinite(budgetYuan) && budgetYuan > 0) {
    amount = Math.min(amount, Math.round(budgetYuan * 0.5 * 100) / 100);
  }
  return { free: false, amount: Math.max(0, amount) };
}
