// @vitest-environment node
/** 6 批 inspect-proof 考卷：当事方鉴权（403）、合同不存在（404）、无图降级、视觉解析、限流。 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const state = vi.hoisted(() => ({
  rateAllowed: true,
  contract: null as Record<string, unknown> | null,
  milestone: null as Record<string, unknown> | null,
  categoryFields: null as Record<string, unknown> | null,
  evidenceRows: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: unknown) => fn,
}));

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: () =>
    state.rateAllowed ? { allowed: true, remaining: 5, resetAt: 0 } : { allowed: false, remaining: 0, resetAt: Date.now() + 60000 },
  rateLimitResponse: () => ({
    status: 429,
    json: async () => ({ error: "请求过于频繁，请稍后再试" }),
  }),
}));

const svcFrom = vi.fn((table: string) => {
  if (table === "contracts") {
    return {
      select: () => ({
        eq: () => ({ single: async () => ({ data: state.contract, error: null }) }),
      }),
    };
  }
  if (table === "demands") {
    return {
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { protocol_id: "p1" }, error: null }) }),
      }),
    };
  }
  if (table === "milestone_schedules") {
    return {
      select: () => ({
        eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: state.milestone, error: null }) }) }),
      }),
    };
  }
  if (table === "protocols") {
    return {
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: state.categoryFields ? { category_fields: state.categoryFields } : null, error: null }) }),
      }),
    };
  }
  if (table === "evidence_log") {
    return {
      select: () => ({
        eq: () => ({
          eq: () => ({
            order: () => ({
              limit: async () => ({ data: state.evidenceRows, error: null }),
            }),
          }),
        }),
      }),
    };
  }
  throw new Error(`unexpected table ${table}`);
});
vi.mock("@/lib/supabase-client", () => ({ getServiceClient: () => ({ from: svcFrom }) }));

import { POST } from "./route";

const handler = POST as unknown as (
  req: Request,
  user: { id: string },
  ctx: { params: Promise<{ id: string }> },
) => Promise<{ status: number; json: () => Promise<Record<string, unknown>> }>;

function call(userId: string, body: unknown, contractId = "c1") {
  const req = new Request(`http://localhost/api/contracts/${contractId}/inspect-proof`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return handler(req, { id: userId }, { params: Promise.resolve({ id: contractId }) });
}

const savedKey = process.env.GEMINI_API_KEY;
function setKey(v: string | undefined) {
  if (v === undefined) delete (process.env as Record<string, string>).GEMINI_API_KEY;
  else (process.env as Record<string, string>).GEMINI_API_KEY = v;
}

beforeEach(() => {
  state.rateAllowed = true;
  state.contract = {
    id: "c1",
    customer_id: "buyer-1",
    provider_id: "seller-1",
    protocol_id: "p1",
    demand_id: "d1",
    terms: JSON.stringify({
      stages: [
        { title: "隐蔽验收", weightPct: 40, acceptance: "隐蔽工程完工对比照片" },
        { title: "完工", weightPct: 60, acceptance: "整体完工确认" },
      ],
    }),
  };
  state.milestone = { id: "m1", contract_id: "c1", title: "隐蔽验收", step_number: 1 };
  state.categoryFields = {
    bizParams: { domainFocus: { photoFacts: ["卫生间漏水墙面霉斑"] } },
  };
  state.evidenceRows = [];
  setKey(undefined);
});
afterEach(() => {
  setKey(savedKey);
  vi.unstubAllGlobals();
});

describe("POST /api/contracts/[id]/inspect-proof", () => {
  it("非当事方 403", async () => {
    const res = await call("stranger", { milestoneId: "m1" });
    expect(res.status).toBe(403);
  });

  it("合同不存在 404", async () => {
    state.contract = null;
    const res = await call("buyer-1", { milestoneId: "m1" });
    expect(res.status).toBe(404);
  });

  it("限流 429", async () => {
    state.rateAllowed = false;
    const res = await call("buyer-1", { milestoneId: "m1" });
    expect(res.status).toBe(429);
  });

  it("当事方无图：200 降级且给出按标准核对清单（含发单现场事实）", async () => {
    const res = await call("buyer-1", { milestoneId: "m1", description: "已完工" });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.ok).toBe(true);
    expect(j.degraded).toBe(true);
    expect(String(j.acceptanceStandard)).toContain("隐蔽工程完工对比照片");
    expect(j.sceneFacts).toEqual(["卫生间漏水墙面霉斑"]);
    const risks = (j.riskPoints as string[]).join("；");
    expect(risks).toContain("亲自核对");
  });

  it("当事方带图：视觉解析回结构化提示", async () => {
    setKey("test-gemini-key");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  verdictHint: "基本符合",
                  matchedPoints: ["完工对比照齐全"],
                  riskPoints: ["墙面边缘细节模糊，建议放大核对"],
                }),
              },
            },
          ],
        }),
      })),
    );
    const res = await call("buyer-1", {
      milestoneId: "m1",
      images: ["data:image/jpeg;base64,abc"],
    });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.degraded).toBe(false);
    expect(j.verdictHint).toBe("基本符合");
    expect(j.matchedPoints).toEqual(["完工对比照齐全"]);
  });

  it("7B 存证真图联动：请求无图时自动取该期存证图做视觉比对", async () => {
    setKey("test-gemini-key");
    state.evidenceRows = [
      { payload: { milestoneId: "m-other", images: ["data:image/jpeg;base64,OTHER"] } },
      { payload: { milestoneId: "m1", images: ["data:image/jpeg;base64,STOREDREAL"] } },
    ];
    let seenImageUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          messages: Array<{ content: Array<{ type: string; image_url?: { url: string } }> }>;
        };
        seenImageUrls = body.messages[0].content
          .filter((p) => p.type === "image_url")
          .map((p) => p.image_url?.url ?? "");
        return {
          ok: true,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    verdictHint: "与现场对比基本一致",
                    matchedPoints: ["漏水点已修复"],
                    riskPoints: ["墙面霉斑需复核"],
                  }),
                },
              },
            ],
          }),
        };
      }),
    );
    const res = await call("buyer-1", { milestoneId: "m1" });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.degraded).toBe(false);
    expect(j.usedStoredImages).toBe(true);
    expect(j.imageCount).toBe(1);
    expect(seenImageUrls).toEqual(["data:image/jpeg;base64,STOREDREAL"]);
  });

  it("4B 伴随文本脱敏：交付说明中的手机号/标签姓名不入视觉模型", async () => {
    setKey("test-gemini-key");
    let seenText = "";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          messages: Array<{ content: Array<{ type: string; text?: string }> }>;
        };
        seenText = body.messages[0].content.map((p) => p.text ?? "").join("\n");
        return {
          ok: true,
          json: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({ verdictHint: "基本符合", matchedPoints: [], riskPoints: [] }),
              },
            }],
          }),
        };
      }),
    );
    const res = await call("buyer-1", {
      milestoneId: "m1",
      images: ["data:image/jpeg;base64,abc"],
      description: "需求方：张三 电话13812345678 已完工检修",
    });
    expect(res.status).toBe(200);
    expect(seenText).not.toContain("13812345678");
    expect(seenText).not.toContain("张三");
    expect(seenText).toContain("[手机号已脱敏]");
  });

  it("非法图片串被过滤走降级（不调视觉）", async () => {
    setKey("test-gemini-key");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const res = await call("seller-1", { milestoneId: "m1", images: ["https://evil.example/x.jpg", 42] });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.degraded).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
