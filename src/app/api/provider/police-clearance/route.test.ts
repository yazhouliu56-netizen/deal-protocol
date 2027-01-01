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
        ? fn(req, currentUser, ctx)
        : ({ status: 401, json: async () => ({ error: "Unauthorized" }) } as never),
}));

const visionMock = vi.fn(async (): Promise<{ content: string; model: string; provider: string } | null> => ({
  content: "", model: "mock-vision", provider: "mock",
}));
vi.mock("@/lib/ai/vision-router", () => ({
  callVisionModel: (...a: unknown[]) => visionMock(...(a as [])),
}));

const detectMock = vi.fn(async (): Promise<unknown> => null);
vi.mock("@/base/ai/forgery", () => ({
  detectImageForgery: (...a: unknown[]) => detectMock(...(a as [])),
}));

vi.mock("@/adapters/ai/gateway/engine", () => ({
  completeText: async () => ({ ok: false, content: "", detail: "mock-no-provider" }),
}));

type Row = Record<string, unknown>;
const FULL_PROFILE: Row = {
  verification_status: "approved",
  phone_verified_at: "2026-09-01T00:00:00Z",
  verification_id_number: "enc-id",
  face_verified_at: "2026-09-01T00:00:00Z",
  created_at: "2026-01-01T00:00:00Z",
  verification_real_name: "张三",
};
let profileRow: Row = { ...FULL_PROFILE };
let qualRow: Row | null = null;
const evidenceRows: Row[] = [];
const qualUpserts: Array<{ row: Row; opts?: unknown }> = [];

function chain(table: string) {
  const c: Record<string, unknown> = {
    select: () => c,
    eq: () => c,
    in: () => c,
    order: () => c,
    limit: () => c,
    maybeSingle: async () => ({
      data: table === "profiles" ? profileRow : table === "provider_qualifications" ? qualRow : null,
      error: null,
    }),
    insert: (row: unknown) => {
      const list = (Array.isArray(row) ? row : [row]) as Row[];
      if (table === "evidence_log") evidenceRows.push(...list.map((r) => ({ created_at: new Date().toISOString(), ...r })));
      return Promise.resolve({ error: null });
    },
    upsert: (row: Row, opts?: unknown) => {
      if (table === "provider_qualifications") qualUpserts.push({ row, opts });
      return Promise.resolve({ error: null });
    },
    then: (res: (v: unknown) => void) => {
      res({ data: table === "evidence_log" ? evidenceRows : [], error: null });
    },
  };
  return c;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (t: string) => chain(t) }),
}));

const { GET, POST } = await import("./route");

const IMG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
function req(body?: Record<string, unknown>) {
  return new Request("http://x/api/provider/police-clearance", {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
}
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
const daysAhead = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

function visionPayload(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    content: JSON.stringify({
      docType: "电子无犯罪记录证明", holderName: "张三", issueDate: daysAgo(10),
      validUntil: "", hasOfficialSeal: true, ...overrides,
    }),
    model: "mock-vision", provider: "mock",
  };
}
function forgeryPass() {
  return {
    isAuthentic: true, overallConfidence: 0.9, riskLevel: "LOW", tamperFlags: [],
    signals: [{ signal: "AI_VISUAL_ARTIFACTS", mode: "vision", passed: true, score: 0.9, detail: "ok" }],
  };
}

beforeEach(() => {
  currentUser = null;
  profileRow = { ...FULL_PROFILE };
  qualRow = null;
  evidenceRows.length = 0;
  qualUpserts.length = 0;
  visionMock.mockClear();
  detectMock.mockClear();
  visionMock.mockResolvedValue(visionPayload());
  detectMock.mockResolvedValue(forgeryPass());
});

describe("GET police-clearance（第2-3B刀）", () => {
  it("未登录 401", async () => {
    expect(((await GET(req())) as { status: number }).status).toBe(401);
  });

  it("返回核验态与最近尝试（不回传真名/原图）", async () => {
    currentUser = { id: "prov1" };
    qualRow = { verified: true, qualification_ref: "AI_VERIFIED", expires_at: daysAhead(100) };
    evidenceRows.push({
      event_type: "police_clearance_attempt", order_id: null, created_at: "2026-12-20T00:00:00.000Z",
      payload: { user_id: "someone-else", status: "verified", reasons: [] },
    });
    evidenceRows.push({
      event_type: "police_clearance_attempt", order_id: null, created_at: "2026-12-21T00:00:00.000Z",
      payload: { user_id: "prov1", status: "pending_review", reasons: ["证明姓名与实名档案不一致，请确认后重新上传"] },
    });
    const res = (await GET(req())) as {
      status: number;
      json: () => Promise<{ verified: boolean; qualificationRef: string | null; lastAttempt: { status: string } | null }>;
    };
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.verified).toBe(true);
    expect(body.qualificationRef).toBe("AI_VERIFIED");
    expect(body.lastAttempt?.status).toBe("pending_review");
    const raw = JSON.stringify(body);
    expect(raw).not.toContain("张三");
    expect(raw).not.toContain("data:image");
  });
});

describe("POST police-clearance（第2-3B刀）", () => {
  it("未完成实名认证 → 406/403 拦截且不调用核验、不发证", async () => {
    currentUser = { id: "prov1" };
    profileRow = { ...FULL_PROFILE, verification_status: "unverified" };
    const res = (await POST(req({ imageDataUrl: IMG }))) as { status: number };
    expect([403, 406]).toContain(res.status);
    expect(detectMock).not.toHaveBeenCalled();
    expect(qualUpserts).toHaveLength(0);
  });

  it("五条件全过 → AI_VERIFIED 自动发证，响应与留痕均无真名/原图", async () => {
    currentUser = { id: "prov1" };
    const before = Date.now();
    const res = (await POST(req({ imageDataUrl: IMG }))) as {
      status: number;
      json: () => Promise<{ ok: boolean; status: string; verified: boolean; expiresAt: string | null }>;
    };
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.status).toBe("verified");
    expect(j.verified).toBe(true);
    expect(qualUpserts).toHaveLength(1);
    expect(qualUpserts[0].row).toMatchObject({
      user_id: "prov1", category: "general", qualification_type: "police_clearance",
      verified: true, qualification_ref: "AI_VERIFIED",
    });
    const exp = Date.parse(String(qualUpserts[0].row.expires_at));
    expect(exp).toBeGreaterThan(before + 165 * 86400_000);
    expect(exp).toBeLessThan(before + 185 * 86400_000);
    expect(JSON.stringify(j)).not.toContain("张三");
    expect(JSON.stringify(j)).not.toContain("data:image");
    const attempt = evidenceRows.find((r) => r.event_type === "police_clearance_attempt");
    expect(attempt?.order_id).toBeNull();
    expect(JSON.stringify(attempt)).not.toContain("张三");
    expect(JSON.stringify(attempt)).not.toContain("data:image");
  });

  it("姓名不符 → pending_review 不发证并落尝试", async () => {
    currentUser = { id: "prov1" };
    visionMock.mockResolvedValue(visionPayload({ holderName: "李四" }));
    const res = (await POST(req({ imageDataUrl: IMG }))) as {
      status: number; json: () => Promise<{ status: string; reasons: string[] }>;
    };
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.status).toBe("pending_review");
    expect(j.reasons.join(" ")).toContain("姓名与实名档案不一致");
    expect(JSON.stringify(j)).not.toContain("李四");
    expect(qualUpserts).toHaveLength(0);
    expect(evidenceRows).toHaveLength(1);
  });

  it("疑伪造 / 防伪未执行 / 已过期 → 均 pending_review 不发证", async () => {
    currentUser = { id: "prov1" };

    detectMock.mockResolvedValue({ ...forgeryPass(), isAuthentic: false, riskLevel: "HIGH", overallConfidence: 0.4, tamperFlags: ["ELA_OVER_SMOOTH"] });
    let res = (await POST(req({ imageDataUrl: IMG }))) as { status: number; json: () => Promise<{ status: string; reasons: string[] }> };
    expect((await res.json()).status).toBe("pending_review");

    detectMock.mockResolvedValue({ ...forgeryPass(), signals: [{ signal: "AI_VISUAL_ARTIFACTS", mode: "metadata-only", passed: true, score: 0.9, detail: "未执行" }] });
    res = (await POST(req({ imageDataUrl: IMG }))) as { status: number; json: () => Promise<{ status: string; reasons: string[] }> };
    const j2 = await res.json();
    expect(j2.status).toBe("pending_review");
    expect(j2.reasons.join(" ")).toContain("未执行");

    detectMock.mockResolvedValue(forgeryPass());
    visionMock.mockResolvedValue(visionPayload({ validUntil: daysAgo(5) }));
    res = (await POST(req({ imageDataUrl: IMG }))) as { status: number; json: () => Promise<{ status: string; reasons: string[] }> };
    const j3 = await res.json();
    expect(j3.status).toBe("pending_review");
    expect(j3.reasons.join(" ")).toContain("已过期");
    expect(qualUpserts).toHaveLength(0);
  });

  it("视觉网关异常（返回 null）→ pending_review 不抛 503、不发证", async () => {
    currentUser = { id: "prov1" };
    visionMock.mockResolvedValue(null);
    const res = (await POST(req({ imageDataUrl: IMG }))) as {
      status: number; json: () => Promise<{ status: string; reasons: string[] }>;
    };
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.status).toBe("pending_review");
    expect(j.reasons.join(" ")).toContain("视觉识别");
    expect(qualUpserts).toHaveLength(0);
  });
});
