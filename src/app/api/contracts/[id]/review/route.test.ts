/**
 * 模块7 互评考卷（更新自 3B）：order_reviews 唯一权威源、双盲提交、齐评揭晓时才加信用。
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
let rows: Array<Record<string, unknown>> = [];
let creditUpdates: Array<Record<string, unknown>> = [];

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
      if (table === "order_reviews") {
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.eq = () => b;
        b.maybeSingle = async () => {
          // 查重路径：按当前 rows 是否含本请求 reviewer——以 rows 是否已有同 reviewer 行近似
          const mine = rows.find((r) => r.reviewer_id === (globalThis as unknown as { __uid?: string }).__uid);
          return { data: mine ?? null, error: null };
        };
        b.insert = (row: Record<string, unknown>) => {
          const inserted = { id: `rev-${rows.length + 1}`, credit_applied: false, ...row };
          rows = [...rows, inserted];
          b.select = () => b;
          b.single = async () => ({ data: { id: inserted.id, blind_state: (inserted as { blind_state?: string }).blind_state }, error: null });
          return b;
        };
        b.update = (row: Record<string, unknown>) => {
          b.select = () => b;
          b.maybeSingle = async () => {
            const first = rows.find((r) => r.blind_state === "blind");
            if (first) Object.assign(first, row);
            return { data: first ?? null, error: null };
          };
          b.then = (res: (v: unknown) => void) => Promise.resolve({ data: [{ id: "x" }], error: null }).then(res);
          return b;
        };
        b.then = (res: (v: unknown) => void) => Promise.resolve({ data: rows, error: null }).then(res);
        return b;
      }
      if (table === "profiles") {
        return {
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: { credit_score: 90 }, error: null }) }),
          }),
          update: (row: Record<string, unknown>) => {
            creditUpdates.push(row);
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      if (table === "credit_events") {
        return { insert: () => Promise.resolve({ error: null }) };
      }
      throw new Error(`unexpected ${table}`);
    },
  }),
}));

const { POST } = await import("./route");
const ctx = { params: Promise.resolve({ id: "c-1" }) };

function makeReq(body: unknown, user: string | null = "cust-1"): Request {
  (globalThis as unknown as { __uid?: string }).__uid = user ?? "";
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  return new Request("http://localhost:3000/api/contracts/c-1/review", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  rows = [];
  creditUpdates = [];
  contractRow = { id: "c-1", customer_id: "cust-1", provider_id: "prov-1", fund_status: "SETTLED" };
});

describe("POST /api/contracts/[id]/review · 模块7 双盲互评", () => {
  it("单方提交：盲态落库、不揭晓、暂不加信用", async () => {
    const res = await POST(makeReq({ rating: 5, comment: "准时专业" }), ctx);
    const json = (await res.json()) as { success: boolean; revealed: boolean };
    expect(res.status).toBe(200);
    expect(json.revealed).toBe(false);
    expect(rows[0]).toMatchObject({ blind_state: "blind", rating: 5, reviewee_id: "prov-1" });
    expect(creditUpdates.length).toBe(0);
  });

  it("负向：重复评价 → 409 DUPLICATE_REVIEW", async () => {
    rows = [{
      id: "rev-0", contract_id: "c-1", reviewer_id: "cust-1", reviewee_id: "prov-1",
      rating: 4, blind_state: "blind", reveal_at: "2099-01-01T00:00:00.000Z", credit_applied: false,
    }];
    const res = await POST(makeReq({ rating: 4 }), ctx);
    const json = (await res.json()) as { error: string };
    expect(res.status).toBe(409);
    expect(json.error).toBe("DUPLICATE_REVIEW");
  });

  it("批19A 冷静期：未到解锁时刻 → 409 REVIEW_COOLDOWN 且不落库；到期后放行", async () => {
    const future = new Date(Date.now() + 2 * 3_600_000).toISOString();
    contractRow = { ...contractRow, review_unlock_at: future };
    const blocked = await POST(makeReq({ rating: 5 }), ctx);
    const bj = (await blocked.json()) as { error: string; code: string; unlockAt: string };
    expect(blocked.status).toBe(409);
    expect(bj.error).toBe("REVIEW_COOLDOWN");
    expect(bj.code).toBe("REVIEW_COOLDOWN");
    expect(bj.unlockAt).toBe(future);
    expect(rows.length).toBe(0);
    contractRow = { ...contractRow, review_unlock_at: new Date(Date.now() - 1000).toISOString() };
    const ok = await POST(makeReq({ rating: 5 }), ctx);
    expect(ok.status).toBe(200);
    expect(rows.length).toBe(1);
  });

  it("第3B刀：公开评语手机号/身份证自动掩码后落库（原文不入公开面）", async () => {
    const res = await POST(
      makeReq({ rating: 5, comment: "服务不错，联系电话13800138000，证件110101199001011234" }),
      ctx,
    );
    expect(res.status).toBe(200);
    const saved = String(rows[0].comment ?? "");
    expect(saved).toContain("138****8000");
    expect(saved).not.toContain("13800138000");
    expect(saved).not.toContain("110101199001011234");
  });

  it("第3B刀：公开评语命中合规 hard 词 → 400 且不落库", async () => {
    const res = await POST(makeReq({ rating: 5, comment: "提供性服务包夜" }), ctx);
    expect(res.status).toBe(400);
    expect(rows).toHaveLength(0);
  });

  it("第3B刀：中性提及保健品不粗暴拦死（200 落库）但回 moderationFlag 审计标记", async () => {
    const res = await POST(makeReq({ rating: 5, comment: "帮阿姨评价，提醒我妈吃保健品" }), ctx);
    const json = (await res.json()) as { moderationFlag?: string };
    expect(res.status).toBe(200);
    expect(rows).toHaveLength(1);
    expect(json.moderationFlag).toBe("违规推销或借贷");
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
