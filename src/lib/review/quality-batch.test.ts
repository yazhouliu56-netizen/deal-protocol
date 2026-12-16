import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/platform/config", () => ({
  getConfig: async () => ({ fees: { qualityBonusRate: 0.02 } }),
}));

import { generateDueReviewDisplayBatches } from "./display-batch";

type Row = Record<string, unknown>;

/**
 * 批19A 批次赏罚集成（fake 服务端）：批次生成后
 * - 三维全优且无违约 → wallet_logs quality_bonus 入账（2% × 本批成交额，幂等键=批次 id）；
 * - 近 5 笔礼仪/整洁低分 ≥2 → profiles.service_promise_required=true（不回传单笔内容）。
 */
function fakeBatchSvc(opts: {
  dimsAll: Array<{ rating_punctuality: number; rating_professionalism: number; rating_cleanliness: number }>;
  recentDims: Array<{ rating_professionalism: number; rating_cleanliness: number }>;
  walletBalance?: number;
}) {
  const now = new Date("2026-12-16T00:00:00.000Z");
  const pending = Array.from({ length: 5 }, (_, i) => ({
    id: `r${i}`,
    reviewee_id: "user-9",
    created_at: "2026-12-01T00:00:00.000Z",
  }));
  const allRows = opts.dimsAll.map((d) => ({ rating: 5, passed_count: 3, ...d }));
  const insertedLogs: Row[] = [];
  const profileUpdates: Row[] = [];
  const walletUpdates: Row[] = [];
  let reviewThenCount = 0;

  const builder = (table: string): Record<string, unknown> => {
    const b: Record<string, unknown> = {
      select: () => b,
      eq: () => b,
      is: () => b,
      in: () => b,
      gte: () => b,
      order: () => b,
      limit: () => b,
      lte: () => b,
      maybeSingle: async () => {
        if (table === "profiles") return { data: { credit_score: 95 }, error: null };
        if (table === "provider_wallets") return { data: { balance: opts.walletBalance ?? 100 }, error: null };
        return { data: null, error: null };
      },
      insert: async (row: Row) => {
        if (table === "wallet_logs") insertedLogs.push(row);
        return { error: null };
      },
      update: (row: Row) => ({
        eq: async () => {
          if (table === "profiles") profileUpdates.push(row);
          if (table === "provider_wallets") walletUpdates.push(row);
          return { error: null };
        },
        in: async () => ({ error: null }),
      }),
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        let payload: unknown = { data: [], error: null };
        if (table === "order_reviews") {
          reviewThenCount += 1;
          if (reviewThenCount === 1) payload = { data: pending, error: null };
          else if (reviewThenCount === 2) payload = { data: allRows, error: null };
          else if (reviewThenCount === 3) payload = { data: opts.recentDims, error: null };
          else payload = { data: pending.map((p, i) => ({ contract_id: `c${i}` })), error: null };
        } else if (table === "warranty_claims") {
          payload = { data: null, count: 0, error: null };
        } else if (table === "contracts") {
          payload = { data: pending.map(() => ({ amount: 200 })), error: null };
        } else if (table === "wallet_logs") {
          payload = { data: [], error: null };
        }
        return Promise.resolve(payload).then(res, rej);
      },
    };
    return b;
  };
  return { svc: { from: (t: string) => builder(t) } as never, insertedLogs, profileUpdates, walletUpdates, now };
}

describe("批19A 批次生成后的全优返佣与承诺门", () => {
  it("三维全优：quality_bonus 按 2% 本批成交额入钱包并写流水", async () => {
    const dims = Array.from({ length: 5 }, () => ({ rating_punctuality: 5, rating_professionalism: 5, rating_cleanliness: 5 }));
    const { svc, insertedLogs, walletUpdates, now } = fakeBatchSvc({
      dimsAll: dims,
      recentDims: dims.map((d) => ({ rating_professionalism: d.rating_professionalism, rating_cleanliness: d.rating_cleanliness })),
      walletBalance: 100,
    });
    const res = await generateDueReviewDisplayBatches(svc, now);
    expect(res.generated).toBe(1);
    const bonus = insertedLogs.find((l) => l.type === "quality_bonus");
    expect(bonus).toBeTruthy();
    expect(bonus?.amount).toBe(20); // 5 单 × ¥200 × 2%
    expect(String(bonus?.description)).toContain("服务全优平台返佣激励");
    expect(walletUpdates[0]?.balance).toBe(120);
  });

  it("近 5 笔礼仪低分 ≥2：置 service_promise_required（内部治理，不发返佣）", async () => {
    const dimsAll = [
      { rating_punctuality: 5, rating_professionalism: 2, rating_cleanliness: 5 },
      { rating_punctuality: 5, rating_professionalism: 5, rating_cleanliness: 2 },
      { rating_punctuality: 5, rating_professionalism: 5, rating_cleanliness: 5 },
      { rating_punctuality: 5, rating_professionalism: 5, rating_cleanliness: 5 },
      { rating_punctuality: 5, rating_professionalism: 5, rating_cleanliness: 5 },
    ];
    const { svc, insertedLogs, profileUpdates, now } = fakeBatchSvc({
      dimsAll,
      recentDims: dimsAll.map((d) => ({ rating_professionalism: d.rating_professionalism, rating_cleanliness: d.rating_cleanliness })),
    });
    const res = await generateDueReviewDisplayBatches(svc, now);
    expect(res.generated).toBe(1);
    expect(profileUpdates.some((u) => u.service_promise_required === true)).toBe(true);
    expect(insertedLogs.some((l) => l.type === "quality_bonus")).toBe(false);
  });
});
