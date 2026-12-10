/**
 * 3A Task1：个人技能档案放开考卷——bio/skills/service_areas 不再被硬拒，
 * 经 PATCH 持久化到 profiles 更新载荷。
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
  withAuth: (fn: (req: Request, user: { id: string; email?: string }, ...rest: unknown[]) => unknown) =>
    async (req: Request, ...rest: unknown[]) => {
      const uid = req.headers.get("x-test-user");
      if (!uid) return { status: 401, json: async () => ({ error: "Unauthorized" }) };
      return fn(req, { id: uid, email: "u@test.dev" }, ...rest);
    },
}));

let updatePayload: Record<string, unknown> | null = null;
vi.mock("@/lib/supabase-route-client", () => ({
  getRouteClient: async () => ({
    from: () => ({
      update: (row: Record<string, unknown>) => {
        updatePayload = row;
        return {
          eq: () => ({
            select: () => ({
              single: async () => ({ data: { id: "u1", ...row }, error: null }),
            }),
          }),
        };
      },
      select: () => ({
        eq: () => ({ single: async () => ({ data: { id: "u1" }, error: null }) }),
      }),
    }),
    auth: { signInWithPassword: async () => ({ error: null }), updateUser: async () => ({ error: null }) },
  }),
}));

const { PATCH } = await import("./route");

function makeReq(body: unknown, user: string | null = "u1"): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  return new Request("http://localhost:3000/api/profile", {
    method: "PATCH",
    headers,
    body: JSON.stringify(body),
  });
}

describe("PATCH /api/profile · 技能档案放开（3A）", () => {
  beforeEach(() => {
    updatePayload = null;
  });

  it("bio/skills/service_areas 写入更新载荷（不再 400 拒绝）", async () => {
    const res = await PATCH(
      makeReq({
        bio: "两年保洁经验，自备工具",
        skills: ["日常保洁", "收纳整理"],
        service_areas: "朝阳区、海淀区",
      }),
    );
    const json = (await res.json()) as { user: Record<string, unknown> | null; error?: string };
    expect(res.status).toBe(200);
    expect(json.error).not.toBe("EXTENDED_PROFILE_UNSUPPORTED");
    expect(updatePayload?.bio).toBe("两年保洁经验，自备工具");
    expect(updatePayload?.skills).toEqual(["日常保洁", "收纳整理"]);
    expect(updatePayload?.service_areas).toBe("朝阳区、海淀区");
  });

  it("skills 传字符串 → 归一为单元素数组", async () => {
    const res = await PATCH(makeReq({ skills: "水电维修" }));
    expect(res.status).toBe(200);
    expect(updatePayload?.skills).toEqual(["水电维修"]);
  });

  it("负向：无登录态 → 401", async () => {
    const res = await PATCH(makeReq({ bio: "x" }, null));
    expect(res.status).toBe(401);
    expect(updatePayload).toBeNull();
  });
});
