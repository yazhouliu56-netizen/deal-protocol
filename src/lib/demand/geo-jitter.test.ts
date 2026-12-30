import { describe, it, expect } from "vitest";
import { jitterPoint, resolveGeoJitterSecret } from "./geo-jitter";

describe("jitterPoint（加盐不可逆）", () => {
  it("偏移幅度 ≤0.015° 且同密钥同 id 确定性", () => {
    const a = jitterPoint("demand-1", 30.5728, 104.0668, "secret-A");
    const b = jitterPoint("demand-1", 30.5728, 104.0668, "secret-A");
    expect(a).toEqual(b);
    expect(Math.abs(a.lat - 30.5728)).toBeLessThanOrEqual(0.015);
    expect(Math.abs(a.lng - 104.0668)).toBeLessThanOrEqual(0.015);
  });

  it("不同密钥同一 id 偏移不同——公开 id 本身无法反算（无密钥哈希不可复现）", () => {
    const a = jitterPoint("demand-1", 30.5728, 104.0668, "secret-A");
    const b = jitterPoint("demand-1", 30.5728, 104.0668, "secret-B");
    expect(a).not.toEqual(b);
  });

  it("未配置专用密钥时回落 PII_ENCRYPTION_KEY，再回落进程盐", () => {
    expect(resolveGeoJitterSecret({ PII_ENCRYPTION_KEY: "k1" } as unknown as NodeJS.ProcessEnv)).toBe("k1");
    const salt = resolveGeoJitterSecret({} as unknown as NodeJS.ProcessEnv);
    expect(salt.length).toBeGreaterThanOrEqual(32);
    expect(resolveGeoJitterSecret({} as unknown as NodeJS.ProcessEnv)).toBe(salt);
  });
});
