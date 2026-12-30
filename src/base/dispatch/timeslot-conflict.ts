/**
 * 全仓唯一时段区间推导与撞单判定（全站重整第 5 批，纯函数零 IO）：
 * 统一优先级：显式 timeslot_start/timeslot_end > startsAt + (durationMinutes || 120 分钟)。
 * - 只有 startsAt 缺 timeslot_end 的订单同样参与判定（旧 assign 双端门漏判根因）；
 * - 只有 timeslot_start 时以该起点 + 时长兜底；无任何起点或区间非法返回 null（不判）。
 */
export interface TimeslotWindowInput {
  timeslot_start?: unknown;
  timeslot_end?: unknown;
  timeslotStart?: unknown;
  timeslotEnd?: unknown;
  startsAt?: unknown;
  durationMinutes?: unknown;
}

export interface DerivedWindow {
  startMs: number;
  endMs: number;
}

export const DEFAULT_WINDOW_MINUTES = 120;

function parseMs(v: unknown): number | null {
  if (typeof v !== "string" || v.trim() === "") return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

function durationMs(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n * 60_000 : DEFAULT_WINDOW_MINUTES * 60_000;
}

/** 推导订单时间窗：起点 = timeslot_start ?? startsAt；终点 = timeslot_end ?? 起点 + 时长。 */
export function deriveDemandWindow(input: TimeslotWindowInput): DerivedWindow | null {
  const startMs = parseMs(input.timeslot_start ?? input.timeslotStart) ?? parseMs(input.startsAt);
  if (startMs === null) return null;
  const explicitEnd = parseMs(input.timeslot_end ?? input.timeslotEnd);
  const endMs = explicitEnd ?? startMs + durationMs(input.durationMinutes);
  if (!(endMs > startMs)) return null;
  return { startMs, endMs };
}

/** 半开区间重叠：端点相接不撞（与 booking slotsOverlap 同口径）。 */
export function windowsOverlap(a: DerivedWindow, b: DerivedWindow): boolean {
  return a.startMs < b.endMs && b.startMs < a.endMs;
}

/** 候选单是否与已有任一单时窗重叠；候选/既有窗无法推导则该单不判（调用方决定 fail-closed 时机）。 */
export function hasTimeslotConflict(
  candidate: TimeslotWindowInput,
  existing: TimeslotWindowInput[],
): boolean {
  const cand = deriveDemandWindow(candidate);
  if (!cand) return false;
  return existing.some((row) => {
    const w = deriveDemandWindow(row);
    return w !== null && windowsOverlap(cand, w);
  });
}
