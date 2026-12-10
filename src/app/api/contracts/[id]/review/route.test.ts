/**
 * 3B Task4 互评考卷：结算后各评一次、重复拦截、信用分真实增减。
 */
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
  withAuth: (fn: (req: Request, user: { id: string }, ...rest: unknown[]) => unknown) =>
    async (req: Request, ...rest: unknown[]) => {
      const uid = req.headers.get("x-test-user");
      if (!uid) return { status: 401, json: async () => ({ error: "Unauthorized" }) };
      return fn(req, { id: uid }, ...rest);
    },
}));

let contractRow: Record<string, unknown> | null;
let insertResult: { error: { code?: string; message: string } | null } = { error: null };
let creditUpdate: Record<string, unknown> | null = null;

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      if (table === "contracts") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: contractRow, error: null }) }),
          }),
        };
      }
      if (table === "contract_reviews") {
        return {
          insert: async () => insertResult,
        };
      }
      if (table === "profiles") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: { credit_score: 90 }, error: null }) }),
          }),
          update: (row: Record<string, unknown>) => {
            creditUpdate = row;
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      throw new Error(`unexpected ${table}`);
    },
  }),
}));

const { POST } = await import("./route");
const ctx = { params: Promise.resolve({ id: "c-1" }) };

function makeReq(body: unknown, user: string | null = "cust-1"): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  return new Request("http://localhost:3000/api/contracts/c-1/review", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  insertResult = { error: null };
  creditUpdate = null;
  contractRow = { id: "c-1", customer_id: "cust-1", provider_id: "prov-1", fund_status: "SETTLED" };
});

describe("POST /api/contracts/[id]/review · 3B 互评", () => {
  it("正向：5 星 → 被评方信用 90→92", async () => {
    const res = await POST(makeReq({ rating: 5, comment: "准时专业" }), ctx);
    const json = (await res.json()) as { success: boolean; creditUpdated: boolean; newCreditScore: number };
    expect(res.status).toBe(200);
    expect(json.creditUpdated).toBe(true);
    expect(json.newCreditScore).toBe(92);
    expect(creditUpdate?.credit_score).toBe(92);
  });

  it("负向：重复评价 → 409 DUPLICATE_REVIEW", async () => {
    insertResult = { error: { code: "23505", message: "duplicate key" } };
    const res = await POST(makeReq({ rating: 4 }), ctx);
    const json = (await res.json()) as { error: string };
    expect(res.status).toBe(409);
    expect(json.error).toBe("DUPLICATE_REVIEW");
  });

  it("负向：未结算 → 409；非当事方 → 403；非法评分 → 400", async () => {
    contractRow = { ...contractRow, fund_status: "HELD" };
    const r1 = await POST(makeReq({ rating: 5 }), ctx);
    expect(r1.status).toBe(409);
    contractRow = { id: "c-1", customer_id: "cust-1", provider_id: "prov-1", fund_status: "SETTLED" };
    const r2 = await POST(makeReq({ rating: 5 }, "stranger"), ctx);
    expect(r2.status).toBe(403);
    const r3 = await POST(makeReq({ rating: 9 }), ctx);
    expect(r3.status).toBe(400);
  });
});
