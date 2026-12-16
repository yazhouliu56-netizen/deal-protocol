import { distanceKm } from "@/base/geo/geo";

/**
 * 批19B 大厅顺路好单参谋（0 AI 成本纯时空计算）：
 * - 仅当候选单终点距在手订单地点 ≤3.5km 且时段衔接缓冲 ≥30 分钟、无任何时段冲突时标记；
 * - 任一在手单时段与候选冲突（重叠或缓冲不足）→ 整体不标（绝不与已有订单撞单）；
 * - 坐标/时窗缺失 → 不标（保守口径，路线不猜测）。
 */
export const ENROUTE_MAX_KM = 3.5;
export const ENROUTE_MIN_BUFFER_MIN = 30;

export interface EnrouteWindow {
  lat: number;
  lng: number;
  startMs: number;
  endMs: number;
}

export interface EnrouteHit {
  distanceKm: number;
  bufferMinutes: number;
  nearestIndex: number;
}

function windowGapMinutes(a: EnrouteWindow, b: EnrouteWindow): number {
  // 返回两窗最近间距（重叠为负值分钟数口径：负=重叠深度）
  if (b.startMs >= a.endMs) return (b.startMs - a.endMs) / 60000;
  if (a.startMs >= b.endMs) return (a.startMs - b.endMs) / 60000;
  return -Math.min(a.endMs, b.endMs) / 60000 + Math.max(a.startMs, b.startMs) / 60000;
}

export function evaluateEnroute(candidate: EnrouteWindow | null, actives: EnrouteWindow[]): EnrouteHit | null {
  if (!candidate || !Number.isFinite(candidate.lat) || !Number.isFinite(candidate.lng)) return null;
  if (!Number.isFinite(candidate.startMs) || !Number.isFinite(candidate.endMs) || candidate.endMs <= candidate.startMs) return null;
  const usable = actives.filter(
    (a) => Number.isFinite(a.lat) && Number.isFinite(a.lng) && Number.isFinite(a.startMs) && Number.isFinite(a.endMs) && a.endMs > a.startMs,
  );
  if (usable.length === 0) return null;
  // 时段冲突红线：任一在手单与候选重叠或缓冲 <30 分钟 → 整体不标顺路
  for (const a of usable) {
    if (windowGapMinutes(a, candidate) < ENROUTE_MIN_BUFFER_MIN) return null;
  }
  let best: EnrouteHit | null = null;
  usable.forEach((a, i) => {
    const km = distanceKm({ lat: a.lat, lng: a.lng }, { lat: candidate.lat, lng: candidate.lng });
    if (km > ENROUTE_MAX_KM) return;
    const hit: EnrouteHit = {
      distanceKm: Math.round(km * 10) / 10,
      bufferMinutes: Math.round(windowGapMinutes(a, candidate)),
      nearestIndex: i,
    };
    if (!best || hit.distanceKm < best.distanceKm) best = hit;
  });
  return best;
}

export function enrouteBadgeLabel(hit: EnrouteHit): string {
  return `🎯 顺路好单（距您上一单仅 ${hit.distanceKm.toFixed(1)}km · 时段可衔接）`;
}
