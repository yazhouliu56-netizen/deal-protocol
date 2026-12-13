import { describe, it, expect, vi } from "vitest";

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

vi.mock("@/lib/supabase-route-client", () => ({
  getRouteClient: async () => ({ rpc: async () => ({ data: { success: true, request_id: "w1" }, error: null }) }),
}));

const { POST } = await import("./route");

function req(body: Record<string, unknown>) {
  return new Request("http://x/api/finance/withdraw", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
const me = { id: "u1" };

describe("提现风控（模块7）", () => {
  it("< ¥10 被拦（防 1 分钱刷流水）", async () => {
    const res = await POST(req({ amount: 5, payoutAccountId: "acc-1" }), me);
    expect(res.status).toBe(400);
    const j = (await res.json()) as { error: string };
    expect(j.error).toContain("最低 ¥10");
  });

  it("超单笔上限被拦", async () => {
    const res = await POST(req({ amount: 999999, payoutAccountId: "acc-1" }), me);
    expect(res.status).toBe(400);
    const j = (await res.json()) as { error: string };
    expect(j.error).toContain("上限");
  });

  it("未绑账号直提被拒（收紧任意自填绕过通道）", async () => {
    const res = await POST(req({ amount: 20, accountInfo: "13800138000", payoutMethod: "ALIPAY" }), me);
    expect(res.status).toBe(400);
    const j = (await res.json()) as { error: string };
    expect(j.error).toContain("绑定");
  });
});
