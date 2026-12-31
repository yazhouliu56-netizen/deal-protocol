// @vitest-environment node
/** 第1C刀考卷：propose 路由对象格式反证不再被置空（复用归一化进规则小法官）。 */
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

vi.mock("@/lib/chat/system-event", () => ({ writeSystemEvent: vi.fn(async () => {}) }));

const updatePayloads: Array<Record<string, unknown>> = [];
function chainFor(table: string) {
  const c: Record<string, unknown> = {
    select: () => c,
    eq: () => c,
    maybeSingle: async () => {
      if (table === "disputes") {
        return {
          data: {
            id: "disp-1", status: "OPEN", reason: "result-mismatch", contract_id: "ct-1",
            evidence: { text: "保洁结果和约定不符，电话13800138000", photos: ["a.jpg"] },
            responder_evidence: { text: "已经免费返工，客户不认可", photos: ["b.jpg", "c.jpg"] },
            proposal_status: null, proposal_expires_at: null,
          },
          error: null,
        };
      }
      if (table === "contracts") {
        return { data: { customer_id: "cust1", provider_id: "prov1", amount: 1000 }, error: null };
      }
      return { data: null, error: null };
    },
    update: (payload: Record<string, unknown>) => {
      if (table === "disputes") updatePayloads.push(payload);
      return c;
    },
    insert: () => Promise.resolve({ error: null }),
    then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
      Promise.resolve({ error: null }).then(res, rej),
  };
  return c;
}
vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (table: string) => chainFor(table) }),
}));

const { POST } = await import("./route");
const handler = POST as unknown as (
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) => Promise<{ status: number; json: () => Promise<Record<string, unknown>> }>;

function call(userId: string | null) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (userId) headers["x-test-user"] = userId;
  return handler(
    new Request("http://localhost/api/disputes/disp-1/propose", {
      method: "POST", headers, body: JSON.stringify({ ratioPct: 30 }),
    }),
    { params: Promise.resolve({ id: "disp-1" }) },
  );
}

beforeEach(() => {
  updatePayloads.length = 0;
});

describe("POST /api/disputes/[id]/propose（第1C刀）", () => {
  it("对象格式反证被归一保留：小法官理由含辩称文本、无对象串、无明文手机号", async () => {
    const res = await call("cust1");
    expect(res.status).toBe(200);
    const update = updatePayloads.find((p) => "ai_rationale" in p);
    expect(update).toBeTruthy();
    const rationale = String(update?.ai_rationale ?? "");
    expect(rationale).toContain("响应者辩称「已经免费返工");
    expect(rationale).not.toContain("[object Object]");
    const raw = JSON.stringify(update);
    expect(raw).not.toContain("13800138000");
    expect(update?.ai_suggested_ratio).not.toBeNull();
  });

  it("未登录 → 401", async () => {
    const res = await call(null);
    expect(res.status).toBe(401);
  });
});
