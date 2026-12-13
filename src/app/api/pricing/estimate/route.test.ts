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
  withAuth: (fn: (req: Request, user: { id: string }) => unknown) =>
    async (req: Request, user: { id: string }) => fn(req, user),
}));

vi.mock("@/adapters/ai/gateway/engine", () => ({
  completeText: async () => ({
    content: JSON.stringify({ recYuan: 250, reason: "陌生品类按同城上门服务行情" }),
  }),
}));

const state = {
  tplRow: null as Record<string, unknown> | null,
  demandRows: [] as Array<{ id: string }>,
  contractAmounts: [] as number[],
};

function builder(table: string) {
  const b: Record<string, unknown> = {};
  b.select = () => b;
  b.eq = () => b;
  b.neq = () => b;
  b.in = () => b;
  b.ilike = () => b;
  b.gte = () => b;
  b.limit = () => b;
  b.maybeSingle = async () => ({ data: state.tplRow, error: null });
  b.then = (res: (v: unknown) => void, rej?: (e: unknown) => void) => {
    if (table === "ammo_templates") return Promise.resolve({ data: state.tplRow ? [state.tplRow] : [], error: null }).then(res, rej);
    if (table === "demands") return Promise.resolve({ data: state.demandRows, error: null }).then(res, rej);
    if (table === "contracts") {
      return Promise.resolve({ data: state.contractAmounts.map((amount) => ({ amount })), error: null }).then(res, rej);
    }
    return Promise.resolve({ data: [], error: null }).then(res, rej);
  };
  return b;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (t: string) => builder(t) }),
}));

const { POST } = await import("./route");

function req(body: Record<string, unknown>, userId = "u-est-1") {
  return {
    r: new Request("http://x/api/pricing/estimate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    user: { id: userId },
  };
}

beforeEach(() => {
  state.tplRow = null;
  state.demandRows = [];
  state.contractAmounts = [];
});

describe("POST /api/pricing/estimate（模块9）", () => {
  it("模板基准注入：数据库改价后建议价跟随（同城跑腿 rec=97）", async () => {
    state.tplRow = {
      ammo_id: "errand-v1", category: "同城跑腿", value_type: "functional", lifecycle_status: "official",
      enabled: true, pricing_config: { minYuan: 90, maxYuan: 160, recYuan: 100, floorYuan: 48 },
      guide_questions: [], aliases: ["跑腿"], definition: {},
    };
    const { r, user } = req({ category: "同城跑腿" });
    const res = await POST(r, user);
    expect(res.status).toBe(200);
    const j = (await res.json()) as { suggestion: { recommendedYuan: number; floorYuan: number } };
    expect(j.suggestion.recommendedYuan).toBe(100);
    expect(j.suggestion.floorYuan).toBe(50); // 模板地板 48 经 round5 只上不下
  });

  it("夜间因子：同条件深夜请求建议价高于白天", async () => {
    const day = req({ category: "同城跑腿" }, "u-est-2");
    const dayJ = (await (await POST(day.r, day.user)).json()) as { suggestion: { recommendedYuan: number } };
    const night = req({ category: "同城跑腿", isNight: true }, "u-est-3");
    const nightJ = (await (await POST(night.r, night.user)).json()) as { suggestion: { recommendedYuan: number; basis: string[] } };
    expect(nightJ.suggestion.recommendedYuan).toBeGreaterThan(dayJ.suggestion.recommendedYuan);
    expect(nightJ.suggestion.basis.some((b) => b.includes("夜间"))).toBe(true);
  });

  it("陌生行业：轻量 AI 精算参与且不跌破规则地板", async () => {
    const { r, user } = req({ category: "宠物上门喂养服务", note: "两只猫三天" }, "u-est-4");
    const res = await POST(r, user);
    const j = (await res.json()) as { suggestion: { recommendedYuan: number; floorYuan: number; basis: string[] } };
    expect(res.status).toBe(200);
    expect(j.suggestion.recommendedYuan).toBeGreaterThanOrEqual(j.suggestion.floorYuan);
    expect(j.suggestion.basis.some((b) => b.includes("AI 行情精算"))).toBe(true);
  });
});
