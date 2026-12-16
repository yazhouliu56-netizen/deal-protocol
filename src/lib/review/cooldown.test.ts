import { describe, expect, it } from "vitest";
import {
  isReviewUnlocked,
  readRemoteFlag,
  REVIEW_COOLDOWN_OFFLINE_MS,
  REVIEW_COOLDOWN_ONLINE_MS,
  resolveContractIsRemote,
  reviewUnlockAtFor,
} from "./cooldown";

describe("批19A 评价冷静期纯口径", () => {
  const NOW = Date.parse("2026-12-16T10:00:00.000Z");

  it("线下上门 +2h、纯线上 +30m", () => {
    expect(Date.parse(reviewUnlockAtFor(NOW, false)) - NOW).toBe(REVIEW_COOLDOWN_OFFLINE_MS);
    expect(Date.parse(reviewUnlockAtFor(NOW, true)) - NOW).toBe(REVIEW_COOLDOWN_ONLINE_MS);
  });

  it("解锁边界：恰达时刻放行；null/非法不锁（存量兼容）", () => {
    const unlock = new Date(NOW + 3_600_000).toISOString();
    expect(isReviewUnlocked(unlock, NOW)).toBe(false);
    expect(isReviewUnlocked(unlock, NOW + 3_600_000)).toBe(true);
    expect(isReviewUnlocked(null, NOW)).toBe(true);
    expect(isReviewUnlocked("garbage", NOW)).toBe(true);
  });

  it("远程标记读取：terms/bizParams 双口径", () => {
    expect(readRemoteFlag({ onlineOnly: true })).toBe(true);
    expect(readRemoteFlag(null, { isRemote: true })).toBe(true);
    expect(readRemoteFlag({ onlineOnly: false })).toBe(false);
    expect(readRemoteFlag(null)).toBe(false);
  });

  it("resolveContractIsRemote：经 demands.protocol_id → bizParams.onlineOnly", async () => {
    const svc = {
      from: (table: string) => {
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => {
            if (table === "contracts") return { data: { terms: {}, demand_id: "d1" }, error: null };
            if (table === "demands") return { data: { protocol_id: "p1" }, error: null };
            if (table === "protocols") return { data: { category_fields: { bizParams: { onlineOnly: true } } }, error: null };
            return { data: null, error: null };
          },
        };
        return chain;
      },
    } as never;
    await expect(resolveContractIsRemote(svc, "c1")).resolves.toBe(true);
  });
});
