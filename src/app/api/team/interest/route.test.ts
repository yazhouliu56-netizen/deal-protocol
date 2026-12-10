/**
 * Phase0 F-02：team/interest 必须登录且表达者恒为会话用户——
 * body 自报 providerId 一律忽略，杜绝冒充他人表达加入意向。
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

const interestMock = vi.fn();
vi.mock("@/modules/m14-team-formation/team-formation", () => ({
  expressTeamInterest: (...args: unknown[]) => interestMock(...args),
}));

const { POST } = await import("./route");

function makeReq(body: unknown, user: string | null = "real-user-1"): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  return new Request("http://localhost:3000/api/team/interest", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("POST /api/team/interest · Phase0 F-02 登录门禁", () => {
  beforeEach(() => {
    interestMock.mockReset();
    interestMock.mockResolvedValue({ ok: true });
  });

  it("负向：无登录态 → 401 不 expressed", async () => {
    const res = await POST(makeReq({ requestId: "r-1", providerId: "real-user-1" }, null));
    expect(res.status).toBe(401);
    expect(interestMock).not.toHaveBeenCalled();
  });

  it("正向：登录且自报他人 providerId → 恒以会话 id expressed", async () => {
    const res = await POST(makeReq({ requestId: "r-1", providerId: "victim" }));
    expect(res.status).toBe(200);
    expect(interestMock).toHaveBeenCalledWith("r-1", "real-user-1");
  });

  it("缺 requestId → 400", async () => {
    const res = await POST(makeReq({ providerId: "real-user-1" }));
    expect(res.status).toBe(400);
    expect(interestMock).not.toHaveBeenCalled();
  });
});
