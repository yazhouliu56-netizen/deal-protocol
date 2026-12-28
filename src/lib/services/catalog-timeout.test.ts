import { describe, expect, it, vi } from "vitest";

/** 第6刀考卷：loadCapsuleStartPrices 查询慢响应时 1200ms 硬超时降级 {}（首页渲染不被 DB 拖死）。 */
const holder = vi.hoisted(() => ({ slow: false }));

vi.mock("../supabase-client", () => ({
  getServiceClient: () => ({
    from: () => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        in: () => chain,
        limit: () => chain,
        then: (res: (v: unknown) => void, rej?: (e: unknown) => unknown) => {
          if (holder.slow) return new Promise<never>(() => {});
          return Promise.resolve({
            data: [
              {
                ammo_id: "errand-v1",
                category: "同城跑腿",
                value_type: "functional",
                lifecycle_status: "official",
                pricing_config: { minYuan: 30, maxYuan: 80, recYuan: 45 },
                guide_questions: [],
                aliases: ["跑腿"],
                enabled: true,
              },
            ],
            error: null,
          }).then(res, rej);
        },
      };
      return chain;
    },
  }),
}));

import { CAPSULE_QUERY_TIMEOUT_MS, loadCapsuleStartPrices } from "./catalog";

describe("loadCapsuleStartPrices 超时降级（第6刀）", () => {
  it("DB 慢查挂起 → 1200ms 硬超时快速回 {}（结构化降级，不悬挂）", async () => {
    holder.slow = true;
    const t0 = Date.now();
    const prices = await loadCapsuleStartPrices();
    const elapsed = Date.now() - t0;
    expect(prices).toEqual({});
    expect(elapsed).toBeLessThan(2000);
    expect(elapsed).toBeGreaterThanOrEqual(CAPSULE_QUERY_TIMEOUT_MS - 50);
  }, 5000);

  it("DB 正常响应 → 按模板起价组装映射（类目 + 别名）", async () => {
    holder.slow = false;
    const prices = await loadCapsuleStartPrices();
    expect(prices["同城跑腿"]).toBe(30);
    expect(prices["跑腿"]).toBe(30);
  });
});
