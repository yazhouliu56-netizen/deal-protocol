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

interface Op {
  method: string;
  args: unknown[];
}

const state = {
  ops: [] as Op[],
  msgRows: [] as Array<Record<string, unknown>>,
  notifPayloads: [] as Array<Record<string, unknown>>,
  insertedRow: null as Record<string, unknown> | null,
};

function builder(table: string, singleData: unknown) {
  const b: Record<string, unknown> = {};
  const rec = (method: string) => (...args: unknown[]) => {
    state.ops.push({ method, args });
    return b;
  };
  b.select = rec("select");
  b.eq = rec("eq");
  b.neq = rec("neq");
  b.in = rec("in");
  b.is = rec("is");
  b.gt = rec("gt");
  b.gte = rec("gte");
  b.lt = rec("lt");
  b.order = rec("order");
  b.limit = rec("limit");
  b.maybeSingle = async () => ({ data: singleData, error: null });
  b.single = async () =>
    table === "contract_messages"
      ? { data: state.insertedRow, error: null }
      : { data: singleData, error: null };
  b.insert = (payload: Record<string, unknown>) => {
    if (table === "notifications") state.notifPayloads.push(payload);
    if (table === "contract_messages") {
      state.insertedRow = { id: "m-new", created_at: "2026-12-13T10:00:00.000Z", ...payload };
    }
    return b;
  };
  b.then = (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
    Promise.resolve({ data: state.msgRows, error: null, count: 0 }).then(res, rej);
  return b;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: (table: string) =>
      builder(
        table,
        table === "contracts"
          ? { id: "c1", customer_id: "me-1", provider_id: "other-1", amount: 100 }
          : null,
      ),
  }),
}));

const { GET, POST } = await import("./route");

const ctx = { params: Promise.resolve({ id: "c1" }) };
const me = { id: "me-1" };

beforeEach(() => {
  state.ops = [];
  state.msgRows = [];
  state.notifPayloads = [];
  state.insertedRow = null;
});

describe("GET /messages 游标口径（模块6）", () => {
  it("首屏：最新 100 条降序取后正序返回", async () => {
    state.msgRows = [
      { id: "m3", created_at: "2026-12-13T10:02:00.000Z" },
      { id: "m2", created_at: "2026-12-13T10:01:00.000Z" },
      { id: "m1", created_at: "2026-12-13T10:00:00.000Z" },
    ];
    const res = await GET(new Request("http://x/api/contracts/c1/messages"), me, ctx);
    const j = (await res.json()) as { messages: Array<{ id: string }> };
    expect(j.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    const orderOp = state.ops.find((o) => o.method === "order");
    expect(orderOp?.args[1]).toMatchObject({ ascending: false });
  });

  it("?after= 用 gte（含边界同毫秒，前端按 id 去重）而非严格 gt", async () => {
    state.msgRows = [{ id: "m9", created_at: "2026-12-13T10:00:00.000Z" }];
    const url = "http://x/api/contracts/c1/messages?after=" + encodeURIComponent("2026-12-13T10:00:00.000Z");
    await GET(new Request(url), me, ctx);
    expect(state.ops.some((o) => o.method === "gte" && o.args[0] === "created_at")).toBe(true);
    expect(state.ops.some((o) => o.method === "gt")).toBe(false);
  });

  it("?before= 用 lt 取更早一页并正序返回", async () => {
    state.msgRows = [
      { id: "m5", created_at: "2026-12-13T09:00:00.000Z" },
      { id: "m4", created_at: "2026-12-13T08:00:00.000Z" },
    ];
    const url = "http://x/api/contracts/c1/messages?before=" + encodeURIComponent("2026-12-13T10:00:00.000Z");
    const res = await GET(new Request(url), me, ctx);
    const j = (await res.json()) as { messages: Array<{ id: string }> };
    expect(j.messages.map((m) => m.id)).toEqual(["m4", "m5"]);
    expect(state.ops.some((o) => o.method === "lt" && o.args[0] === "created_at")).toBe(true);
  });
});

describe("POST /messages 通知深链（模块6）", () => {
  it("发送成功后给对方落带 link_url 与 chat 分类的通知", async () => {
    const req = new Request("http://x/api/contracts/c1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ msgType: "text", content: "师傅在吗" }),
    });
    const res = await POST(req, me, ctx);
    expect(res.status).toBe(201);
    expect(state.notifPayloads).toHaveLength(1);
    expect(state.notifPayloads[0].user_id).toBe("other-1");
    expect(state.notifPayloads[0].link_url).toBe("/workspace/contracts/c1?chat=open");
    expect(state.notifPayloads[0].metadata).toMatchObject({ contractId: "c1", category: "chat" });
  });

  it("第3B刀：命中保健品推销词 → 消息照常落库放行，回传软防骗提示（非阻断）", async () => {
    const req = new Request("http://x/api/contracts/c1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ msgType: "text", content: "我妈日常吃保健品，你那款也推荐下呗" }),
    });
    const res = await POST(req, me, ctx);
    const j = (await res.json()) as { antiFraudNotice?: string; antiBypass?: unknown };
    expect(res.status).toBe(201);
    expect(state.insertedRow).toBeTruthy();
    expect(j.antiFraudNotice).toContain("推销保健品");
  });

  it("第3B刀：单发手机号不打标、不加防骗提示（既有克制口径不变）", async () => {
    const req = new Request("http://x/api/contracts/c1/messages", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ msgType: "text", content: "我电话13800138000，到了打给我" }),
    });
    const res = await POST(req, me, ctx);
    const j = (await res.json()) as { antiFraudNotice?: string; antiBypass?: unknown };
    expect(res.status).toBe(201);
    expect(j.antiBypass).toBeNull();
    expect(j.antiFraudNotice).toBeUndefined();
  });
});
