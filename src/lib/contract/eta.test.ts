import { describe, expect, it } from "vitest";
import { buildEtaSteps, distanceBand, etaMinutesFor, haversineKm, parsePointWkt } from "./eta";

describe("批18 ETA 纯逻辑", () => {
  it("POINT(lng lat) 解析", () => {
    expect(parsePointWkt("POINT(116.40 39.90)")).toEqual({ lat: 39.9, lng: 116.4 });
    expect(parsePointWkt("garbage")).toBeNull();
    expect(parsePointWkt(null)).toBeNull();
  });

  it("EWKB 十六进制点位解析（PostgREST geography 回包形态）", () => {
    const buf = Buffer.alloc(25);
    buf[0] = 1;
    buf.writeUInt32LE(0x20000001, 1);
    buf.writeUInt32LE(4326, 5);
    buf.writeDoubleLE(116.4712, 9);
    buf.writeDoubleLE(39.99, 17);
    const parsed = parsePointWkt(buf.toString("hex").toUpperCase());
    expect(parsed).not.toBeNull();
    expect(parsed!.lat).toBeCloseTo(39.99, 6);
    expect(parsed!.lng).toBeCloseTo(116.4712, 6);
  });

  it("直线距离与公里档位（粗粒度不出精确值）", () => {
    const km = haversineKm({ lat: 39.9, lng: 116.4 }, { lat: 39.91, lng: 116.41 });
    expect(km).toBeGreaterThan(1);
    expect(km).toBeLessThan(2);
    expect(distanceBand(0.4).label).toBe("约不到 1 公里");
    expect(distanceBand(2.5).label).toBe("约 1–3 公里");
    expect(distanceBand(4).label).toBe("约 3–5 公里");
    expect(distanceBand(7).label).toBe("约 5–10 公里");
    expect(distanceBand(25).label).toBe("约 10 公里以上");
  });

  it("ETA 分钟数 5 分钟起步、5 的倍数", () => {
    expect(etaMinutesFor(0.2)).toBe(5);
    expect(etaMinutesFor(3)).toBe(5);
    expect(etaMinutesFor(10)).toBe(20);
  });

  it("五步时间线状态推进与在途详情", () => {
    const departed = buildEtaSteps({ demandStatus: "DEPARTED", hasSubmittedProof: false, distanceKm: 2.2, nowMs: Date.parse("2026-12-15T08:00:00.000Z") });
    expect(departed.map((s) => s.state)).toEqual(["done", "current", "todo", "todo", "todo"]);
    expect(departed[1].detail).toContain("约 1–3 公里");
    expect(departed[1].detail).toContain("预计");
    const serving = buildEtaSteps({ demandStatus: "STARTED", hasSubmittedProof: false, distanceKm: null });
    expect(serving.map((s) => s.state)).toEqual(["done", "done", "done", "current", "todo"]);
    const done = buildEtaSteps({ demandStatus: "STARTED", hasSubmittedProof: true, distanceKm: null });
    expect(done[4].state).toBe("current");
  });
});
