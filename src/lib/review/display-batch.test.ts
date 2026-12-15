import { describe, expect, it } from "vitest";
import { generateDueReviewDisplayBatches, monthBucketLabel, shuffleDeterministic } from "./display-batch";

function fakeSvc(opts: {
  pending: Array<{ id: string; reviewee_id: string; created_at: string }>;
  allRatings: Array<{ rating: number | null; passed_count: number | null }>;
  creditScore: number;
}) {
  const inserts: Array<Record<string, unknown>> = [];
  const updates: Array<Record<string, unknown>> = [];
  const builder = (table: string): Record<string, unknown> => {
    const b: Record<string, unknown> = {
      select: () => b,
      eq: () => b,
      is: () => b,
      order: () => b,
      gt: () => b,
      lte: () => b,
      in: () => b,
      limit: () => b,
      maybeSingle: async () =>
        table === "profiles"
          ? { data: { credit_score: opts.creditScore }, error: null }
          : { data: null, error: null },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        const data = table === "order_reviews" ? opts.pending : table === "profiles" ? [] : [];
        return Promise.resolve({ data, error: null }).then(res, rej);
      },
      insert: async (row: Record<string, unknown>) => {
        inserts.push(row);
        return { error: null };
      },
      update: (row: Record<string, unknown>) => ({
        in: async () => {
          updates.push(row);
          return { error: null };
        },
        eq: async () => {
          updates.push(row);
          return { error: null };
        },
      }),
    };
    return b;
  };
  // order_reviews 全量查询（累计均分）与 pending 查询共用同一 fake 时序：用计数区分在测试内单独构造
  return { svc: { from: (t: string) => builder(t) } as never, inserts, updates };
}

describe("批15 展示批次生成", () => {
  it("满 5 条生成批次：visible_at 在 3~7 天抖动窗、快照聚合正确并回填行归属", async () => {
    const now = new Date("2026-09-03T12:00:00.000Z");
    const pending = Array.from({ length: 5 }, (_, i) => ({
      id: `r${i}`,
      reviewee_id: "user-1",
      created_at: "2026-09-02T00:00:00.000Z",
    }));
    // 两段式 fake：第一次 order_reviews 查询回 pending；第二次（累计）回 5 行评分
    const inserts: Array<Record<string, unknown>> = [];
    const updates: Array<Record<string, unknown>> = [];
    let reviewQueryCount = 0;
    const svc = {
      from: (table: string) => {
        const b: Record<string, unknown> = {
          select: () => b,
          eq: () => b,
          is: () => b,
          order: () => b,
          limit: () => b,
          maybeSingle: async () => ({ data: table === "profiles" ? { credit_score: 91 } : null, error: null }),
          insert: async (row: Record<string, unknown>) => {
            inserts.push(row);
            return { error: null };
          },
          update: (row: Record<string, unknown>) => ({
            in: async () => {
              updates.push(row);
              return { error: null };
            },
          }),
          then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
            let data: unknown[] = [];
            if (table === "order_reviews") {
              reviewQueryCount += 1;
              data = reviewQueryCount === 1 ? pending : pending.map(() => ({ rating: 5, passed_count: 3 }));
            }
            return Promise.resolve({ data, error: null }).then(res, rej);
          },
        };
        return b;
      },
    } as never;
    const res = await generateDueReviewDisplayBatches(svc, now);
    expect(res.generated).toBe(1);
    expect(inserts).toHaveLength(1);
    const batch = inserts[0];
    expect(batch.avg_rating).toBe(5);
    expect(batch.review_count).toBe(5);
    expect(batch.credit_display).toBe(91);
    const visibleMs = Date.parse(String(batch.visible_at));
    expect(visibleMs).toBeGreaterThanOrEqual(now.getTime() + 3 * 24 * 3600_000);
    expect(visibleMs).toBeLessThanOrEqual(now.getTime() + 7 * 24 * 3600_000 + 1000);
    expect(updates[0]?.display_batch_id).toBe(batch.id);
  });

  it("未满 5 且未超 14 天不生成", async () => {
    const { svc } = fakeSvc({
      pending: [{ id: "r1", reviewee_id: "user-2", created_at: "2026-09-03T00:00:00.000Z" }],
      allRatings: [],
      creditScore: 80,
    });
    const res = await generateDueReviewDisplayBatches(svc, new Date("2026-09-03T12:00:00.000Z"));
    expect(res.generated).toBe(0);
  });

  it("月份桶与确定性乱序", () => {
    expect(monthBucketLabel("2026-09-15T10:00:00.000Z")).toBe("2026年9月");
    expect(monthBucketLabel("garbage")).toBe("");
    const items = [1, 2, 3, 4, 5, 6, 7, 8];
    const a = shuffleDeterministic(items, "user-1");
    const b = shuffleDeterministic(items, "user-1");
    expect(a).toEqual(b);
    expect([...a].sort((x, y) => x - y)).toEqual(items);
  });
});
