import { describe, expect, it } from "vitest";
import { adviseReviewAppeal } from "./appeal-advice";

function fakeSvc(opts: {
  review: Record<string, unknown> | null;
  disputes: Array<Record<string, unknown>>;
  badReviews: number;
}) {
  const builder = (table: string): Record<string, unknown> => {
    const b: Record<string, unknown> = {
      select: () => b,
      eq: () => b,
      lte: () => b,
      limit: () => b,
      maybeSingle: async () => ({ data: table === "order_reviews" ? opts.review : null, error: null }),
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
        const data =
          table === "disputes"
            ? opts.disputes
            : table === "order_reviews"
              ? Array.from({ length: opts.badReviews }, () => ({ id: "bad" }))
              : [];
        return Promise.resolve({ data, error: null }).then(res, rej);
      },
    };
    return b;
  };
  return { from: (t: string) => builder(t) } as never;
}

describe("批15 报复差评申诉 AI 初审建议", () => {
  it("无纠纷上下文 + 评价人低分泛滥 → 建议屏蔽(hide)", async () => {
    const svc = fakeSvc({
      review: { id: "rev1", contract_id: "c1", reviewer_id: "rev", reviewee_id: "me", rating: 1, comment: "差" },
      disputes: [],
      badReviews: 6,
    });
    const advice = await adviseReviewAppeal(svc, { reviewId: "rev1", appellantId: "me", reason: "怀疑报复" });
    expect(advice.recommendation).toBe("hide");
    expect(advice.score).toBeGreaterThanOrEqual(65);
  });

  it("申诉人曾在该合同争议中败诉 → 建议维持(keep)", async () => {
    const svc = fakeSvc({
      review: { id: "rev1", contract_id: "c1", reviewer_id: "rev", reviewee_id: "me", rating: 1, comment: "迟到且态度差，证据在聊天记录里很清楚写着时间" },
      disputes: [{ status: "RESOLVED", initiator_id: "rev", loser_id: "me" }],
      badReviews: 0,
    });
    const advice = await adviseReviewAppeal(svc, { reviewId: "rev1", appellantId: "me", reason: "怀疑报复" });
    expect(advice.recommendation).toBe("keep");
  });
});
