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
  withAuth: (fn: (req: Request, user: { id: string }, ...a: unknown[]) => unknown) => fn,
}));

vi.mock("@/lib/matching/objective-rate", () => ({
  getObjectiveRates: async () => new Map(),
}));

const mockSupabase = { from: vi.fn() };

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => mockSupabase,
}));

const { GET } = await import("./route");

/** 通用 thenable 链替身：select/eq/in/order/limit 链式自返，await 得预置行，maybeSingle 取首行。 */
function chainFor(rows: unknown[]) {
  const c: Record<string, unknown> = {
    select: () => c,
    eq: () => c,
    neq: () => c,
    in: () => c,
    order: () => c,
    limit: () => c,
    is: () => c,
    maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
    single: async () => ({ data: rows[0] ?? null, error: null }),
    then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
      Promise.resolve({ data: rows, count: rows.length, error: null }).then(res, rej),
  };
  return c;
}

const PROFILE_WITH_PII = {
  id: "u-target",
  name: "王小明",
  credit_score: 92,
  created_at: "2026-01-01T00:00:00Z",
  verification_status: "approved",
  verification_real_name: "王小明",
  skills_gate: "OPEN",
  verification_certificates: ["ADMIN_APPROVED:2026-12-01"],
  avatar_preset: "sky",
  bio: "靠谱师傅",
  service_areas: "望京",
  dispute_losses: 0,
  // 以下为毒饵字段：一旦出现在响应里即 PII 泄漏（路由本就不查这些列，替身故意塞入证明白名单组装）
  phone: "13800138000",
  email: "victim@secret.test",
  verification_id_number: "110101199001011234",
  balance: 99999,
};

function setup(profile: unknown) {
  mockSupabase.from.mockImplementation((table: string) => {
    if (table === "profiles") return chainFor(profile ? [profile] : []);
    if (table === "contracts") return chainFor([{ id: "c1" }, { id: "c2" }]);
    if (table === "evidence_chain") return chainFor([{ rating: 5 }, { rating: 4 }]);
    if (table === "order_reviews") return chainFor([]);
    if (table === "credit_events") {
      return chainFor([{ delta: 2, reason: "完成订单加分", created_at: "2026-12-01T00:00:00Z" }]);
    }
    return chainFor([]);
  });
}

const params = (id: string) => [{ params: Promise.resolve({ id }) }];

function collectKeys(v: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(v)) {
    for (const x of v) collectKeys(x, out);
  } else if (v && typeof v === "object") {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      out.add(k);
      collectKeys(val, out);
    }
  }
  return out;
}

beforeEach(() => {
  mockSupabase.from.mockClear();
});

describe("公开信任名片接口（模块1 PII 零泄漏）", () => {
  it("返回白名单 DTO 且全响应绝无 PII 键与毒饵值", async () => {
    setup(PROFILE_WITH_PII);
    const res = await GET(new Request("http://local/api/users/u-target/trust-profile"), { id: "viewer1" }, ...params("u-target"));
    expect(res.status).toBe(200);
    const body = await res.json();
    const tp = body.trustProfile;
    expect(tp.displayName).toBe("王**"); // 昵称==真名且已核验 → 掩码
    expect(tp.verified).toBe(true);
    expect(tp.creditScore).toBe(92);
    expect(tp.skillBadges).toContain("高敏技能资质已通过平台审核");
    expect(tp.avatarPreset).toBe("sky");

    const keys = collectKeys(body);
    for (const forbidden of ["phone", "email", "verification_id_number", "verification_real_name", "balance", "id_number"]) {
      expect(keys.has(forbidden), `响应不应包含键 ${forbidden}`).toBe(false);
    }
    const raw = JSON.stringify(body);
    for (const poison of ["13800138000", "victim@secret.test", "110101199001011234", "99999", "王小明"]) {
      expect(raw.includes(poison), `响应不应包含毒饵值 ${poison}`).toBe(false);
    }
  });

  it("用户不存在 → 404", async () => {
    setup(null);
    const res = await GET(new Request("http://local/api/users/nope/trust-profile"), { id: "viewer1" }, ...params("nope"));
    expect(res.status).toBe(404);
  });
});
