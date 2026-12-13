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
  withAuth: (fn: unknown) => fn,
}));

const state = { dupExists: true, inserts: 0 };

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: () => {
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = () => b;
      b.maybeSingle = async () => ({ data: state.dupExists ? { id: "acc-existing" } : null, error: null });
      b.insert = () => {
        state.inserts += 1;
        return b;
      };
      b.single = async () => ({ data: { id: "acc-new" }, error: null });
      b.then = (res: (v: unknown) => void) => Promise.resolve({ data: null, error: null, count: 0 }).then(res);
      return b;
    },
  }),
}));

const { POST } = await import("./route");

beforeEach(() => {
  state.dupExists = true;
  state.inserts = 0;
});

describe("收款账号防重复（模块7）", () => {
  it("同渠道同账号重复绑定被 409 拒绝且不插入", async () => {
    const req = new Request("http://x/api/finance/payout-accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel: "ALIPAY", holderName: "测试员", accountNo: "13800138000" }),
    });
    const res = await POST(req, { id: "u1" });
    expect(res.status).toBe(409);
    expect(state.inserts).toBe(0);
  });
});
