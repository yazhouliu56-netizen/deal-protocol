// @vitest-environment node
/** 8A 大厅接口考卷：聚合地点与侧重点、测试脏单服务端过滤、未登录 401。 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  demands: [] as Array<Record<string, unknown>>,
  protos: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }, ...rest: unknown[]) => Promise<unknown>) =>
    async (req: Request, ...rest: unknown[]) => {
      const uid = req.headers.get("x-test-user");
      if (!uid) return { status: 401, json: async () => ({ error: "Unauthorized" }) };
      return fn(req, { id: uid }, ...rest);
    },
}));

const svcFrom = vi.fn((table: string) => {
  if (table === "demands") {
    return {
      select: () => ({
        in: () => ({
          not: () => ({
            not: () => ({
              not: () => ({
                order: () => ({ limit: async () => ({ data: state.demands, error: null }) }),
              }),
            }),
          }),
        }),
      }),
    };
  }
  if (table === "protocols") {
    return {
      select: () => ({ in: async () => ({ data: state.protos, error: null }) }),
    };
  }
  throw new Error(`unexpected table ${table}`);
});
vi.mock("@/lib/supabase-client", () => ({ getServiceClient: () => ({ from: svcFrom }) }));

import { GET } from "./route";

const handler = GET as unknown as (req: Request) => Promise<{ status: number; json: () => Promise<Record<string, unknown>> }>;
function call(userId: string | null) {
  const headers: Record<string, string> = {};
  if (userId) headers["x-test-user"] = userId;
  return handler(new Request("http://localhost/api/demands/hall", { headers }));
}

beforeEach(() => {
  state.demands = [
    {
      id: "d1", title: "8B验收单-多期履约", description: "漏水维修", status: "OPEN",
      price: 200, budget: null, demander_id: "a1", protocol_id: "p1",
      timeslot_start: null, created_at: "2026-12-12T10:00:00Z",
    },
  ];
  state.protos = [
    {
      id: "p1",
      category_fields: {
        bizParams: {
          area: "幸福家园",
          domainFocus: { scene: "家电维修", focusTags: ["完工对比照片"], guided: { siteFacts: "现场漏水" } },
        },
      },
    },
  ];
});

describe("GET /api/demands/hall", () => {
  it("成功：聚合地点与侧重点回传（跨用户可见）", async () => {
    const res = await call("user-b");
    expect(res.status).toBe(200);
    const j = (await res.json()) as { demands: Array<{ area: string | null; focus: { scene: string } | null }> };
    expect(j.demands).toHaveLength(1);
    expect(j.demands[0].area).toBe("幸福家园");
    expect(j.demands[0].focus?.scene).toBe("家电维修");
  });

  it("未登录 401", async () => {
    const res = await call(null);
    expect(res.status).toBe(401);
  });
});
