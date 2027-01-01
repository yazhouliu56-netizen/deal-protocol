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
  withAuth: (fn: (req: Request, user: { id: string }, ...a: unknown[]) => unknown) =>
    (req: Request, ctx?: unknown) => fn(req, { id: "provider-1" }, ctx ?? { params: Promise.resolve({ id: "d-1" }) }),
}));

const brushState = vi.hoisted(() => ({ hit: false }));
vi.mock("@/lib/gang-rules", () => ({
  checkMutualBrushPair: async () => ({ hit: brushState.hit, count: brushState.hit ? 3 : 0 }),
  meetupSafetyPackage: () => ({ send: false, reasons: [] }),
}));

const upserts: Array<Record<string, unknown>> = [];
let demandRow: Record<string, unknown> | null;
let protoRow: Record<string, unknown> | null;
let existingQuote: Record<string, unknown> | null;
let profileTierState = "low";
let profileCertsState: unknown = [];
let profileOnlineState: boolean | undefined = undefined;
let categoryRowsState: Array<Record<string, unknown>> = [];
let qualRowsState: Array<Record<string, unknown>> = [];
let creditRowState: Record<string, unknown> | null = null;

function chain(rows: unknown[], single: unknown) {
  const c: Record<string, unknown> = {
    select: () => c,
    eq: () => c,
    in: () => c,
    order: () => c,
    maybeSingle: async () => ({ data: single ?? rows[0] ?? null, error: null }),
    single: async () => ({ data: single ?? rows[0] ?? null, error: null }),
    upsert: (row: Record<string, unknown>) => {
      upserts.push(row);
      return {
        select: () => ({
          single: async () => ({ data: { id: "q-1", status: "pending", ...row }, error: null }),
        }),
      };
    },
    then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
      Promise.resolve({ data: rows, error: null }).then(res, rej),
  };
  return c;
}

const FULL = {
  verification_status: "approved",
  phone_verified_at: "2026-09-01T00:00:00Z",
  verification_id_number: "enc",
  face_verified_at: "2026-09-01T00:00:00Z",
  created_at: "2026-09-27T00:00:00Z",
  skills_risk_tier: "low",
  verification_certificates: [],
};

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      if (table === "demands") return chain(demandRow ? [demandRow] : [], demandRow);
      if (table === "protocols") return chain(protoRow ? [protoRow] : [], protoRow);
      if (table === "profiles") return chain([{ ...FULL, skills_risk_tier: profileTierState, verification_certificates: profileCertsState, ...(profileOnlineState !== undefined ? { is_online: profileOnlineState } : {}) }], { ...FULL, skills_risk_tier: profileTierState, verification_certificates: profileCertsState, ...(profileOnlineState !== undefined ? { is_online: profileOnlineState } : {}) });
      if (table === "provider_categories") return chain(categoryRowsState, null);
      if (table === "provider_qualifications") return chain(qualRowsState, null);
      if (table === "credit_records") return chain(creditRowState ? [creditRowState] : [], creditRowState);
      if (table === "demand_quotes") return chain(existingQuote ? [existingQuote] : [], existingQuote);
      throw new Error(`unexpected table ${table}`);
    },
  }),
}));

const { POST } = await import("./route");

function postReq(body: Record<string, unknown>) {
  return new Request("http://localhost/api/demands/d-1/quotes", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  upserts.length = 0;
  demandRow = { id: "d-1", demander_id: "demander-1", status: "OPEN", title: "保洁", protocol_id: "p-1", timeslot_start: null, timeslot_end: null };
  protoRow = { category_fields: { bizParams: { quoteMode: "B" } }, risk_tier: "low" };
  existingQuote = null;
  profileTierState = "low";
  profileCertsState = [];
  profileOnlineState = undefined;
  categoryRowsState = [];
  qualRowsState = [];
  creditRowState = null;
  brushState.hit = false;
});

describe("POST /api/demands/[id]/quotes（模块2 模式B）", () => {
  it("B 模式提交报价成功（201，落 amount/message）", async () => {
    const res = await POST(postReq({ amount: 180, message: "含工具，明早到" }));
    expect(res.status).toBe(201);
    expect(upserts[0]).toMatchObject({ amount: 180, message: "含工具，明早到", status: "pending", provider_id: "provider-1" });
  });

  it("非 B 模式 → 409 QUOTE_MODE_NOT_MULTI", async () => {
    protoRow = { category_fields: { bizParams: { quoteMode: "A1" } }, risk_tier: "low" };
    const res = await POST(postReq({ amount: 180 }));
    const j = (await res.json()) as { code: string };
    expect(res.status).toBe(409);
    expect(j.code).toBe("QUOTE_MODE_NOT_MULTI");
    expect(upserts).toHaveLength(0);
  });

  it("已有 rejected 报价不可再提 → 409 QUOTE_LOCKED", async () => {
    existingQuote = { id: "q-9", status: "rejected" };
    const res = await POST(postReq({ amount: 170 }));
    const j = (await res.json()) as { code: string };
    expect(res.status).toBe(409);
    expect(j.code).toBe("QUOTE_LOCKED");
  });

  it("第 5 批持证门：high + 未审自由文本 → 409 SKILLS_CERT_REQUIRED 零报价落库", async () => {
    profileTierState = "high";
    profileCertsState = [{ note: "已持证", source: "manual-register", verified: false, status: "pending_review" }];
    const res = await POST(postReq({ amount: 180, message: "含工具" }));
    const j = (await res.json()) as { code?: string };
    expect(res.status).toBe(409);
    expect(j.code).toBe("SKILLS_CERT_REQUIRED");
    expect(upserts).toHaveLength(0);
  });

  it("金额非法 → 400", async () => {
    const res = await POST(postReq({ amount: 0 }));
    expect(res.status).toBe(400);
  });

  it("第2B刀离线门：profiles.is_online=false → 403 PROVIDER_OFFLINE", async () => {
    profileOnlineState = false;
    const res = await POST(postReq({ amount: 180 }));
    const j = (await res.json()) as { code?: string };
    expect(res.status).toBe(403);
    expect(j.code).toBe("PROVIDER_OFFLINE");
    expect(upserts).toHaveLength(0);
  });

  it("第2B刀离线门：任一类目行 is_online=false → 403 PROVIDER_OFFLINE", async () => {
    categoryRowsState = [{ is_online: true }, { is_online: false }];
    const res = await POST(postReq({ amount: 180 }));
    const j = (await res.json()) as { code?: string };
    expect(res.status).toBe(403);
    expect(j.code).toBe("PROVIDER_OFFLINE");
    expect(upserts).toHaveLength(0);
  });

  it("第2B刀资质回落：high + 自由文本未审 + provider_qualifications verified → 201 放行", async () => {
    profileTierState = "high";
    profileCertsState = [{ note: "已持证", source: "manual-register", verified: false, status: "pending_review" }];
    qualRowsState = [{ verified: true }];
    const res = await POST(postReq({ amount: 180 }));
    expect(res.status).toBe(201);
  });

  it("第2B刀互刷环：与需求方近期交易频繁 → 409 MUTUAL_BRUSH_SUSPECT", async () => {
    brushState.hit = true;
    const res = await POST(postReq({ amount: 180 }));
    const j = (await res.json()) as { code?: string };
    expect(res.status).toBe(409);
    expect(j.code).toBe("MUTUAL_BRUSH_SUSPECT");
    expect(upserts).toHaveLength(0);
  });

  it("推送回归：违法文本与互刷同命中时合规硬拦优先（400 COMPLIANCE_BLOCKED 先于 409）", async () => {
    brushState.hit = true;
    const res = await POST(postReq({ amount: 180, message: "提供性服务包夜" }));
    const j = (await res.json()) as { code?: string };
    expect(res.status).toBe(400);
    expect(j.code).toBe("COMPLIANCE_BLOCKED");
    expect(upserts).toHaveLength(0);
  });

  it("第2B刀信用底线：credit_records.base_score=20 → 403 CREDIT_SCORE_TOO_LOW；45 分放行", async () => {
    creditRowState = { base_score: 20 };
    const low = await POST(postReq({ amount: 180 }));
    const lj = (await low.json()) as { code?: string };
    expect(low.status).toBe(403);
    expect(lj.code).toBe("CREDIT_SCORE_TOO_LOW");
    expect(upserts).toHaveLength(0);
    creditRowState = { base_score: 45 };
    const ok = await POST(postReq({ amount: 180 }));
    expect(ok.status).toBe(201);
  });

  it("第2B刀信用底线：无 credit_records 行的新人默认放行（201）", async () => {
    creditRowState = null;
    const res = await POST(postReq({ amount: 180 }));
    expect(res.status).toBe(201);
  });

  it("第2-3A刀：elder_companion 缺任一考试证 → 403 ONBOARDING_EXAM_REQUIRED 零报价", async () => {
    protoRow = { category_fields: { category: "居家轻养老陪伴", bizParams: { quoteMode: "B" } }, risk_tier: "low" };
    qualRowsState = [{ qualification_type: "redline_quiz", verified: true, expires_at: new Date(Date.now() + 86400_000).toISOString() }];
    const res = await POST(postReq({ amount: 180 }));
    const j = (await res.json()) as { code?: string; reason?: string };
    expect(res.status).toBe(403);
    expect(j.code).toBe("ONBOARDING_EXAM_REQUIRED");
    expect(upserts).toHaveLength(0);
  });

  it("第2-3A刀：care_companion 双证齐全未过期 → 201；已过期 → 403", async () => {
    const future = new Date(Date.now() + 86400_000).toISOString();
    const past = new Date(Date.now() - 86400_000).toISOString();
    protoRow = { category_fields: { category: "看护陪诊", bizParams: { quoteMode: "B" } }, risk_tier: "low" };
    qualRowsState = [
      { qualification_type: "redline_quiz", verified: true, expires_at: future },
      { qualification_type: "empathy_interview", verified: true, expires_at: past },
    ];
    const expired = await POST(postReq({ amount: 180 }));
    expect(expired.status).toBe(403);
    expect(((await expired.json()) as { code?: string }).code).toBe("ONBOARDING_EXAM_REQUIRED");
    expect(upserts).toHaveLength(0);

    qualRowsState = [
      { qualification_type: "redline_quiz", verified: true, expires_at: future },
      { qualification_type: "empathy_interview", verified: true, expires_at: future },
    ];
    const ok = await POST(postReq({ amount: 180 }));
    expect(ok.status).toBe(201);
  });

  it("第2-3A刀：非养老陪诊类目无双证不受影响（仍 201）", async () => {
    protoRow = { category_fields: { category: "家政保洁", bizParams: { quoteMode: "B" } }, risk_tier: "low" };
    qualRowsState = [];
    const res = await POST(postReq({ amount: 180 }));
    expect(res.status).toBe(201);
  });
});
