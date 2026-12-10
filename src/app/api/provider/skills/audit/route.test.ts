/**
 * 3A Task1 技能预审接口考卷：LLM 优先 + 规则地板（max 合并）+ 落库透出。
 */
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

const outcomeHolder = vi.hoisted(() => ({
  current: { ok: false, content: "", detail: "no providers" } as {
    ok: boolean; content: string; detail?: string; provider?: string;
  },
}));
vi.mock("@/adapters/ai/gateway/engine", () => ({
  completeText: async () => outcomeHolder.current,
}));

let updatePayload: Record<string, unknown> | null = null;
vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: () => ({
      update: (row: Record<string, unknown>) => {
        updatePayload = row;
        return { eq: async () => ({ error: null }) };
      },
    }),
  }),
}));

const { POST } = await import("./route");

function makeReq(body: unknown, user: string | null = "skill-user-1"): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  return new Request("http://localhost:3000/api/provider/skills/audit", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("POST /api/provider/skills/audit · LLM 预审 + 规则地板", () => {
  beforeEach(() => {
    updatePayload = null;
    outcomeHolder.current = { ok: false, content: "", detail: "no providers" };
  });

  it("负向：无登录态 → 401", async () => {
    const res = await POST(makeReq({ text: "会保洁" }, null));
    expect(res.status).toBe(401);
  });

  it("LLM 低估风险被规则地板抬升：高压电工自述 → high + CERT_REQUIRED + 落库", async () => {
    outcomeHolder.current = {
      ok: true,
      content: JSON.stringify({ tags: ["电工"], riskTier: "low", summary: "看起来低风险" }),
      provider: "gemini-lite",
    };
    const res = await POST(makeReq({ text: "持高压电工证，做配电箱安装维修" }));
    const json = (await res.json()) as {
      riskTier: string; gate: string; needsCertificate: boolean; source: string; persisted: boolean;
    };
    expect(res.status).toBe(200);
    expect(json.riskTier).toBe("high");
    expect(json.gate).toBe("CERT_REQUIRED");
    expect(json.needsCertificate).toBe(true);
    expect(json.source).toBe("llm");
    expect(json.persisted).toBe(true);
    expect(updatePayload?.skills_risk_tier).toBe("high");
    expect(updatePayload?.skills_gate).toBe("CERT_REQUIRED");
  });

  it("网关全灭 → 规则兜底：普通保洁 → low + OPEN + 规则标签", async () => {
    outcomeHolder.current = { ok: false, content: "", detail: "no providers" };
    const res = await POST(makeReq({ text: "会日常保洁和收纳整理，干了两年" }));
    const json = (await res.json()) as {
      tags: string[]; riskTier: string; gate: string; source: string;
    };
    expect(res.status).toBe(200);
    expect(json.source).toBe("rules");
    expect(json.riskTier).toBe("low");
    expect(json.gate).toBe("OPEN");
    expect(json.tags).toContain("日常保洁");
  });

  it("空自述 → 400", async () => {
    const res = await POST(makeReq({ text: "  " }));
    expect(res.status).toBe(400);
  });
});
