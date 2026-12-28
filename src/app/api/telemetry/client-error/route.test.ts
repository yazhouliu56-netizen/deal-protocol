import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

const inserted: Array<{ name: string; value: number; tags: Record<string, string> }> = [];
vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: () => ({
      insert: async (row: { name: string; value: number; tags: Record<string, string> }) => {
        inserted.push(row);
        return { error: null };
      },
    }),
  }),
}));

const { POST } = await import("./route");

function req(body: unknown, ip: string) {
  return new Request("http://localhost/api/telemetry/client-error", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  inserted.length = 0;
});

describe("POST /api/telemetry/client-error（第5刀短码上报）", () => {
  it("合法上报剥离 PII 后落 metric_events：仅白名单标签、零个人信息", async () => {
    const res = await POST(
      req(
        {
          ref: "REF-ABCDEFGH",
          route: "/workspace/contracts/550e8400-e29b-41d4-a716-446655440000?phone=13812345678",
          digest: "d1a2b3c4",
          kind: "TypeError",
          source: "root",
          message: "张三 13812345678 身份证110101199001011234",
          userName: "张三",
          phone: "13812345678",
          chatText: "这是聊天正文不应落库",
        },
        "203.0.113.10",
      ),
    );
    expect(res.status).toBe(200);
    expect(inserted).toHaveLength(1);
    const row = inserted[0];
    expect(row.name).toBe("client_error_trace");
    expect(Object.keys(row.tags).sort()).toEqual(["digest", "kind", "ref", "route", "source"]);
    const blob = JSON.stringify(row);
    expect(blob).not.toContain("13812345678");
    expect(blob).not.toContain("张三");
    expect(blob).not.toContain("聊天正文");
    expect(row.tags.route).toBe("/workspace/contracts/:id");
  });

  it("非法 REF → 400 且不落库", async () => {
    const res = await POST(req({ ref: "REF-00000000", route: "/" }, "203.0.113.11"));
    expect(res.status).toBe(400);
    expect(inserted).toHaveLength(0);
  });

  it("限流防刷：同 IP 60s 内第 21 次 → 429", async () => {
    const ip = "203.0.113.99";
    let lastStatus = 0;
    for (let i = 0; i < 21; i++) {
      const res = await POST(req({ ref: "REF-ABCDEFGH", route: "/" }, ip));
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  });
});
