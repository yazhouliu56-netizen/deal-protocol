import { describe, expect, it } from "vitest";
import { checkRateLimitDb } from "./rate-limit";

function fakeRpcSvc(sequence: Array<{ allowed: boolean; current_count: number }>) {
  let i = 0;
  const resetAt = new Date(Date.now() + 60_000).toISOString();
  return {
    rpc: async () => {
      const row = sequence[Math.min(i, sequence.length - 1)];
      i += 1;
      return { data: [{ allowed: row.allowed, current_count: row.current_count, reset_at: resetAt }], error: null };
    },
  } as never;
}

describe("批13 DB 限流 checkRateLimitDb", () => {
  it("走 RPC 原子计数：允许/允许/拒绝与 remaining 正确", async () => {
    const svc = fakeRpcSvc([
      { allowed: true, current_count: 1 },
      { allowed: true, current_count: 2 },
      { allowed: false, current_count: 3 },
    ]);
    const cfg = { windowMs: 60_000, maxRequests: 2 };
    const r1 = await checkRateLimitDb("t:db-rate", cfg, svc);
    const r2 = await checkRateLimitDb("t:db-rate", cfg, svc);
    const r3 = await checkRateLimitDb("t:db-rate", cfg, svc);
    expect([r1.allowed, r2.allowed, r3.allowed]).toEqual([true, true, false]);
    expect(r1.remaining).toBe(1);
    expect(r3.remaining).toBe(0);
    expect(r1.resetAt).toBeGreaterThan(Date.now());
  });

  it("RPC 异常回落内存限流（无库沙盒不阻断主链）", async () => {
    const bad = { rpc: async () => ({ data: null, error: { message: "function missing" } }) } as never;
    const cfg = { windowMs: 60_000, maxRequests: 1 };
    const key = `t:db-fallback-${Date.now()}`;
    const r1 = await checkRateLimitDb(key, cfg, bad);
    const r2 = await checkRateLimitDb(key, cfg, bad);
    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(false);
  });
});
