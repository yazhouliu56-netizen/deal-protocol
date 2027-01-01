import { describe, expect, it } from "vitest";
import { isTargetProtected, normalizeUuid, TARGET_PROTECTION_MS } from "./targeted";

describe("批12 定向邀约保护窗（第2-2A刀缩短为 4h）", () => {
  const created = "2026-09-01T08:00:00.000Z";
  const t0 = Date.parse(created);
  it("创建后 4h 内受保护，期满转公开", () => {
    expect(isTargetProtected(created, t0 + 1000)).toBe(true);
    expect(isTargetProtected(created, t0 + TARGET_PROTECTION_MS - 1)).toBe(true);
    expect(isTargetProtected(created, t0 + TARGET_PROTECTION_MS)).toBe(false);
    expect(isTargetProtected(created, t0 + TARGET_PROTECTION_MS + 3600_000)).toBe(false);
  });
  it("第2-2A刀边界：3h 仍保护、5h 已过期放开（破 24h 死锁）", () => {
    expect(TARGET_PROTECTION_MS).toBe(4 * 3600_000);
    expect(isTargetProtected(created, t0 + 3 * 3600_000)).toBe(true);
    expect(isTargetProtected(created, t0 + 5 * 3600_000)).toBe(false);
  });
  it("缺失/非法时间不保护（fail-open 回落公开池）", () => {
    expect(isTargetProtected(null, t0)).toBe(false);
    expect(isTargetProtected("garbage", t0)).toBe(false);
  });
  it("normalizeUuid 只接受规范 UUID", () => {
    expect(normalizeUuid("123e4567-e89b-12d3-a456-426614174000")).toBe("123e4567-e89b-12d3-a456-426614174000");
    expect(normalizeUuid("not-a-uuid")).toBeNull();
    expect(normalizeUuid(123)).toBeNull();
    expect(normalizeUuid(undefined)).toBeNull();
  });
});
