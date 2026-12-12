import { describe, it, expect } from "vitest";
import { consumeGuestInterpretQuota, GUEST_INTERPRET_LIMIT, GUEST_INTERPRET_MAX_TEXT } from "./guest-interpret-quota";

describe("游客解读配额（模块1 防薅算力）", () => {
  it("每 IP 每 24h 最多 3 次真实 AI 调用，第 4 次拒绝", () => {
    const ip = `203.0.113.${Math.floor(Math.random() * 200) + 10}`;
    expect(consumeGuestInterpretQuota(ip).allowed).toBe(true);
    expect(consumeGuestInterpretQuota(ip).allowed).toBe(true);
    const third = consumeGuestInterpretQuota(ip);
    expect(third.allowed).toBe(true);
    expect(third.remaining).toBe(0);
    expect(consumeGuestInterpretQuota(ip).allowed).toBe(false);
  });

  it("不同 IP 配额互不影响", () => {
    const a = `198.51.100.${Math.floor(Math.random() * 200) + 10}`;
    const b = `192.0.2.${Math.floor(Math.random() * 200) + 10}`;
    consumeGuestInterpretQuota(a);
    consumeGuestInterpretQuota(a);
    consumeGuestInterpretQuota(a);
    expect(consumeGuestInterpretQuota(a).allowed).toBe(false);
    expect(consumeGuestInterpretQuota(b).allowed).toBe(true);
  });

  it("配额窗口为 24 小时且游客文本上限 200 字", () => {
    expect(GUEST_INTERPRET_LIMIT).toEqual({ windowMs: 24 * 60 * 60 * 1000, maxRequests: 3 });
    expect(GUEST_INTERPRET_MAX_TEXT).toBe(200);
  });
});
