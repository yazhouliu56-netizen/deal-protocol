import { beforeEach, describe, expect, it, vi } from "vitest";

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
    (req: Request) => fn(req, { id: "admin-1" }),
}));

let profileRow: Record<string, unknown> | null = { role: "admin", roles: null };
const svc = {
  from: (table: string) => {
    if (table !== "profiles") throw new Error(`unexpected table ${table}`);
    const b: Record<string, unknown> = {
      select: () => b,
      eq: () => b,
      maybeSingle: async () => ({ data: profileRow, error: null }),
    };
    return b;
  },
};
vi.mock("@/lib/supabase-client", () => ({ getServiceClient: () => svc }));
vi.mock("@/lib/ai/action-log", () => ({ logAiAction: vi.fn(async () => {}) }));

const complete = vi.fn();
vi.mock("@/adapters/ai/gateway/engine", () => ({
  completeText: (opts: unknown) => complete(opts),
}));

const { POST } = await import("./route");

function makeReq(body: Record<string, unknown>) {
  return new Request("http://localhost:3000/api/admin/compliance/ai-recheck", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  profileRow = { role: "admin", roles: null };
  complete.mockReset();
});

describe("POST /api/admin/compliance/ai-recheck · 4A 升级", () => {
  it("judge 档 + jsonMode + 入模脱敏（手机号不入模）", async () => {
    complete.mockResolvedValue({
      ok: true,
      content: JSON.stringify({ verdict: "whitelist", reason: "摄影造型合法表达", pattern: "丝袜摄影造型" }),
    });
    const res = await POST(makeReq({
      excerpt: "联系电话13812345678咨询丝袜摄影造型拍摄",
      reasons: ["着装偏好提示"],
      categoryKey: "摄影活动",
    }));
    const json = (await res.json()) as { verdict?: string; pattern?: string };
    expect(res.status).toBe(200);
    expect(json.verdict).toBe("whitelist");
    expect(json.pattern).toBe("丝袜摄影造型");
    const opts = complete.mock.calls[0][0] as {
      task?: string;
      jsonMode?: boolean;
      messages?: Array<{ content?: unknown }>;
    };
    expect(opts.task).toBe("judge");
    expect(opts.jsonMode).toBe(true);
    const userText = String(opts.messages?.[1]?.content ?? "");
    expect(userText).not.toContain("13812345678");
    expect(userText).toContain("丝袜摄影");
  });

  it("AI 建议危险 pattern（含硬拦截根词）→ 强制降级 keep 且不回 pattern", async () => {
    complete.mockResolvedValue({
      ok: true,
      content: JSON.stringify({ verdict: "whitelist", reason: "建议加白", pattern: "出售毒品" }),
    });
    const res = await POST(makeReq({ excerpt: "出售毒品的联系方式", reasons: ["违法违规要求"] }));
    const json = (await res.json()) as { verdict?: string; pattern?: string };
    expect(res.status).toBe(200);
    expect(json.verdict).toBe("keep");
    expect(json.pattern).toBe("");
  });

  it("非管理员 403 且不调模型", async () => {
    profileRow = { role: "demander", roles: null };
    const res = await POST(makeReq({ excerpt: "任意文本" }));
    expect(res.status).toBe(403);
    expect(complete).not.toHaveBeenCalled();
  });
});
