import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }) => unknown) =>
    (req: Request) => fn(req, { id: "cust-1" }),
}));

vi.mock("@/lib/review/reveal", () => ({
  revealContractReviews: async () => [],
  reviewRevealAt: () => "2099-01-01T00:00:00.000Z",
  starToPassedCount: (n: number) => n,
}));

const state = {
  inserted: [] as Array<Record<string, unknown>>,
};

function makeChain(table: string) {
  const b: Record<string, unknown> = {
    select: () => b,
    eq: () => b,
    is: () => b,
    in: () => b,
    limit: () => b,
    maybeSingle: async () => ({ data: null, error: null }),
    single: async () => {
      if (table === "contracts") {
        return {
          data: { id: "c-1", protocol_id: "p-1", customer_id: "cust-1", provider_id: "prov-1", fund_status: "SETTLED" },
          error: null,
        };
      }
      return { data: { id: "rev-1" }, error: null };
    },
    insert: (row: Record<string, unknown>) => {
      state.inserted.push(row);
      return b;
    },
    then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
      Promise.resolve({ data: [], error: null }).then(res, rej),
  };
  return b;
}

const svc = { from: (table: string) => makeChain(table) };
vi.mock("@/lib/supabase-route-client", () => ({ getRouteClient: async () => svc }));
vi.mock("@/lib/supabase-client", () => ({ getServiceClient: () => svc }));

import { POST } from "./route";

function postReq(body: Record<string, unknown>) {
  return new Request("http://test/api/reviews", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  state.inserted = [];
});

describe("POST /api/reviews 遗留入口加固（第3B刀）", () => {
  it("合规 hard 词 → 400 且不落库", async () => {
    const res = await POST(postReq({ contractId: "c-1", rating: 5, comment: "提供性服务包夜" }));
    expect(res.status).toBe(400);
    expect(state.inserted).toHaveLength(0);
  });

  it("公开评语手机号/身份证掩码后落库", async () => {
    const res = await POST(
      postReq({ contractId: "c-1", rating: 5, comment: "服务不错，电话13800138000，证件110101199001011234" }),
    );
    expect(res.status).toBe(201);
    const reviewRows = state.inserted.filter((r) => "comment" in r);
    expect(reviewRows).toHaveLength(1);
    const saved = String(reviewRows[0].comment ?? "");
    expect(saved).toContain("138****8000");
    expect(saved).not.toContain("13800138000");
    expect(saved).not.toContain("110101199001011234");
  });

  it("推销词命中 → 照常落库但回 moderationFlag 标记（不拦死）", async () => {
    const res = await POST(postReq({ contractId: "c-1", rating: 4, comment: "推荐保健品包治百病" }));
    const j = (await res.json()) as { moderationFlag?: string };
    expect(res.status).toBe(201);
    expect(state.inserted.filter((r) => "comment" in r)).toHaveLength(1);
    expect(state.inserted.some((r) => r.source === "reviews.legacy.moderation")).toBe(true);
    expect(j.moderationFlag).toBe("违规推销或借贷");
  });
});
