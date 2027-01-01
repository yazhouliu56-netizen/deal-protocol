import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

let currentUser: { id: string } | null = null;
vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }, ...a: unknown[]) => unknown) =>
    (req: Request, ctx?: unknown) =>
      currentUser
        ? fn(req, currentUser, ctx ?? { params: Promise.resolve({ id: "ct1" }) })
        : ({ status: 401, json: async () => ({ error: "Unauthorized" }) } as never),
}));

const completeMock = vi.fn(
  async (): Promise<{ ok: boolean; content: string; provider?: string; detail?: string }> => ({
    ok: true, content: "今日简报润色正文，现场已整理妥当。", provider: "mock",
  }),
);
vi.mock("@/adapters/ai/gateway/engine", () => ({
  completeText: (...a: unknown[]) => completeMock(...(a as [])),
}));

type Row = Record<string, unknown>;
const contractRow: Row = {
  id: "ct1", customer_id: "cust1", provider_id: "prov1", demand_id: "d1", account_group_id: "fam1",
};
const groupMembers = [
  { user_id: "cust1", member_role: "elder_member" },
  { user_id: "payer1", member_role: "payer_admin" },
  { user_id: "owner1", member_role: "payer_admin" },
];
const evidenceRows: Row[] = [];
const notificationInserts: Row[] = [];

function chain(table: string) {
  const filters: Array<[string, unknown]> = [];
  const single =
    table === "contracts" ? contractRow :
    table === "demands" ? { account_group_id: "fam1" } :
    table === "account_groups" ? { owner_user_id: "owner1" } :
    table === "profiles" ? { role: "user" } : null;
  const baseRows = (): Row[] => {
    if (table === "group_members") return groupMembers as Row[];
    if (table === "evidence_log") {
      let rows = [...evidenceRows];
      for (const [col, val] of filters) {
        if (col === "event_type") rows = rows.filter((r) => r.event_type === val);
        if (col === "__in_event_type" && Array.isArray(val)) rows = rows.filter((r) => val.includes(r.event_type as string));
      }
      return rows;
    }
    return [];
  };
  const c: Record<string, unknown> = {
    select: () => c,
    eq: (col: string, val: unknown) => { filters.push([col, val]); return c; },
    in: (col: string, val: unknown) => { filters.push([`__in_${col}`, val]); return c; },
    order: () => c,
    limit: () => c,
    maybeSingle: async () => ({ data: single, error: null }),
    single: async () => ({ data: single, error: null }),
    insert: (row: unknown) => {
      const list = (Array.isArray(row) ? row : [row]) as Row[];
      if (table === "evidence_log") evidenceRows.push(...list);
      if (table === "notifications") notificationInserts.push(...list);
      return Promise.resolve({ error: null });
    },
    then: (res: (v: unknown) => void) => res({ data: baseRows(), error: null }),
  };
  return c;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (table: string) => chain(table) }),
}));

const { GET, POST } = await import("./route");

function req(body?: Record<string, unknown>) {
  return new Request("http://x/api/contracts/ct1/briefing", {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}
const ctx = { params: Promise.resolve({ id: "ct1" }) };

beforeEach(() => {
  currentUser = null;
  evidenceRows.length = 0;
  notificationInserts.length = 0;
  completeMock.mockClear();
  completeMock.mockResolvedValue({ ok: true, content: "今日简报润色正文，现场已整理妥当。", provider: "mock" });
  evidenceRows.push({
    event_type: "safety_briefing",
    order_id: null,
    created_at: "2026-12-20T12:00:00Z",
    payload: {
      contract_id: "ct1", demand_id: "d1", author_id: "prov1",
      summary_text: "现场已整理", polished_text: "今日简报正文",
      fall_risks: ["地毯门槛易滑"], ai_polished: true, proof_count: 2,
      photo_url: "https://secret.example/photo.jpg", phone: "13800138000",
    },
  });
});

describe("GET /api/contracts/[id]/briefing（第2-1B刀）", () => {
  it("未登录 401；无关第三方 403", async () => {
    expect(((await GET(req(), ctx)) as { status: number }).status).toBe(401);
    currentUser = { id: "stranger1" };
    expect(((await GET(req(), ctx)) as { status: number }).status).toBe(403);
  });

  it("payer_admin 200 白名单：正文/隐患/时间/计数，零私密 URL 与手机号", async () => {
    currentUser = { id: "payer1" };
    const res = (await GET(req(), ctx)) as { status: number; json: () => Promise<{ briefing: Record<string, unknown> }> };
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.briefing.polishedText).toBe("今日简报正文");
    expect(body.briefing.fallRisks).toEqual(["地毯门槛易滑"]);
    expect(body.briefing.aiPolished).toBe(true);
    expect(body.briefing.proofCount).toBe(2);
    const raw = JSON.stringify(body);
    expect(raw).not.toContain("secret.example");
    expect(raw).not.toContain("13800138000");
  });
});

describe("POST /api/contracts/[id]/briefing（第2-1B刀）", () => {
  it("非服务方 403 不落库；短文本 400", async () => {
    currentUser = { id: "cust1" };
    const before = evidenceRows.length;
    const r = (await POST(req({ summaryText: "现场已整理好可以放心" }), ctx)) as { status: number };
    expect(r.status).toBe(403);
    expect(evidenceRows).toHaveLength(before);

    currentUser = { id: "prov1" };
    const short = (await POST(req({ summaryText: "好" }), ctx)) as { status: number };
    expect(short.status).toBe(400);
  });

  it("服务方提交：掩码脱敏 + AI 润色落库 order_id=null + 通知买家与代付人去重", async () => {
    currentUser = { id: "prov1" };
    const res = (await POST(req({
      summaryText: "现场已整理，联系电话13800138000可随时找我",
      fallRisks: ["浴室缺少防滑垫", "不存在的隐患"],
    }), ctx)) as { status: number; json: () => Promise<{ briefing: { aiPolished: boolean; polishedText: string } }> };
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.briefing.aiPolished).toBe(true);
    expect(body.briefing.polishedText).toContain("润色正文");
    const inserted = evidenceRows[evidenceRows.length - 1];
    expect(inserted.order_id).toBeNull();
    expect(inserted.event_type).toBe("safety_briefing");
    const payload = inserted.payload as Record<string, unknown>;
    expect(payload.contract_id).toBe("ct1");
    expect(String(payload.summary_text)).not.toContain("13800138000");
    expect(String(payload.summary_text)).toContain("****");
    expect(payload.fall_risks).toEqual(["浴室缺少防滑垫"]);
    const ids = notificationInserts.map((n) => n.user_id).sort();
    expect(ids).toEqual(["cust1", "owner1", "payer1"]);
  });

  it("网关失败优雅回落模板：200 且 aiPolished=false 不抛 503", async () => {
    completeMock.mockResolvedValue({ ok: false, content: "", detail: "no providers" });
    currentUser = { id: "prov1" };
    const res = (await POST(req({ summaryText: "现场已整理完毕，地面干净" }), ctx)) as { status: number; json: () => Promise<{ briefing: { aiPolished: boolean; polishedText: string } }> };
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.briefing.aiPolished).toBe(false);
    expect(body.briefing.polishedText).toContain("现场已整理完毕");
  });
});
