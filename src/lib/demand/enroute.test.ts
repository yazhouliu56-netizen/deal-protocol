import { describe, expect, it } from "vitest";
import { enrouteBadgeLabel, evaluateEnroute, type EnrouteWindow } from "./enroute";

const H = 3_600_000;
const T0 = Date.parse("2026-12-20T10:00:00.000Z");

const active: EnrouteWindow = { lat: 39.99, lng: 116.4712, startMs: T0, endMs: T0 + H };
const nearAfter: EnrouteWindow = { lat: 39.995, lng: 116.475, startMs: T0 + 2 * H, endMs: T0 + 3 * H };

describe("批19B 顺路好单参谋纯判定", () => {
  it("距离近且时段衔接缓冲充足 → 标记顺路（含徽章文案）", () => {
    const hit = evaluateEnroute(nearAfter, [active]);
    expect(hit).not.toBeNull();
    expect(hit!.distanceKm).toBeLessThanOrEqual(3.5);
    expect(hit!.bufferMinutes).toBeGreaterThanOrEqual(30);
    expect(enrouteBadgeLabel(hit!)).toContain("顺路好单");
    expect(enrouteBadgeLabel(hit!)).toContain("km");
  });

  it("时段撞单绝不标顺路（重叠与缓冲不足均拒）", () => {
    const overlap: EnrouteWindow = { ...nearAfter, startMs: T0 + 0.5 * H, endMs: T0 + 1.5 * H };
    expect(evaluateEnroute(overlap, [active])).toBeNull();
    const tight: EnrouteWindow = { ...nearAfter, startMs: T0 + H + 20 * 60000, endMs: T0 + 2 * H };
    expect(evaluateEnroute(tight, [active])).toBeNull();
    const exactlyThirty: EnrouteWindow = { ...nearAfter, startMs: T0 + H + 30 * 60000, endMs: T0 + 2 * H };
    expect(evaluateEnroute(exactlyThirty, [active])).not.toBeNull();
  });

  it("终点距上一单 >3.5km 不标；无在手单/缺时窗不标", () => {
    const far: EnrouteWindow = { lat: 40.06, lng: 116.56, startMs: T0 + 2 * H, endMs: T0 + 3 * H };
    expect(evaluateEnroute(far, [active])).toBeNull();
    expect(evaluateEnroute(nearAfter, [])).toBeNull();
    expect(evaluateEnroute(null, [active])).toBeNull();
    expect(evaluateEnroute({ ...nearAfter, endMs: nearAfter.startMs }, [active])).toBeNull();
  });

  it("候选在上一单之前且缓冲充足同样可顺路", () => {
    const before: EnrouteWindow = { lat: 39.995, lng: 116.475, startMs: T0 - 2 * H, endMs: T0 - H };
    expect(evaluateEnroute(before, [active])?.bufferMinutes).toBeGreaterThanOrEqual(30);
  });
});
