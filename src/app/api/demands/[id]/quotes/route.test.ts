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

const upserts: Array<Record<string, unknown>> = [];
let demandRow: Record<string, unknown> | null;
let protoRow: Record<string, unknown> | null;
let existingQuote: Record<string, unknown> | null;
let profileTierState = "low";
let profileCertsState: unknown = [];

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
      if (table === "profiles") return chain([{ ...FULL, skills_risk_tier: profileTierState, verification_certificates: profileCertsState }], { ...FULL, skills_risk_tier: profileTierState, verification_certificates: profileCertsState });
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
});
