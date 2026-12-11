/**
 * 3B H10：证据真 SHA-256（64 位）+ payload 不存整图。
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

let inserted: Record<string, unknown> | null = null;
vi.mock("@/lib/supabase-route-client", () => ({
  getRouteClient: async () => ({
    from: (table: string) => {
      if (table === "contracts") {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({ data: { id: "c-1", provider_id: "prov-1", customer_id: "cust-1" }, error: null }),
            }),
          }),
        };
      }
      if (table === "evidence_log") {
        return {
          select: () => ({
            eq: () => ({
              order: () => ({
                limit: () => Promise.resolve({ data: [{ hash: "prevhash" }] }),
              }),
            }),
          }),
          insert: async (row: Record<string, unknown>) => {
            inserted = row;
            return { error: null };
          },
        };
      }
      throw new Error(`unexpected ${table}`);
    },
  }),
}));

const { POST } = await import("./route");

function makeReq(user: string | null = "prov-1"): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (user) headers["x-test-user"] = user;
  return new Request("http://localhost:3000/api/provider/upload-proof", {
    method: "POST",
    headers,
    body: JSON.stringify({
      contractId: "c-1",
      imageData: "data:image/png;base64,QUJD".repeat(50),
      description: "完工照片",
    }),
  });
}

beforeEach(() => {
  inserted = null;
});

describe("POST /api/provider/upload-proof · 真哈希", () => {
  it("hash 为 64 位小写 hex，payload 不含整图", async () => {
    const res = await POST(makeReq());
    const json = (await res.json()) as { success: boolean; hash: string };
    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.hash).toMatch(/^[0-9a-f]{64}$/);
    const payload = inserted?.payload as Record<string, unknown>;
    expect(payload.imageData).toBeUndefined();
    expect(payload.photoHash).toBe(json.hash);
    expect(typeof payload.imageBytes).toBe("number");
  });

  it("7B 真图存证：有界图逐图 SHA-256 + milestoneId 入 payload；超限图被过滤", async () => {
    const good = "data:image/jpeg;base64," + "A".repeat(400);
    const tooBig = "data:image/jpeg;base64," + "B".repeat(300_000);
    const req = new Request("http://localhost:3000/api/provider/upload-proof", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-user": "prov-1" },
      body: JSON.stringify({
        contractId: "c-1",
        imageData: "完工说明",
        description: "第1期交付：隐蔽验收",
        milestoneId: "m-1",
        images: [good, tooBig, "https://evil.example/x.jpg"],
      }),
    });
    const res = await POST(req);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { imageCount: number };
    expect(json.imageCount).toBe(1);
    const payload = inserted?.payload as Record<string, unknown>;
    expect(payload.images).toEqual([good]);
    expect(payload.milestoneId).toBe("m-1");
    const list = payload.imageSha256List as string[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("负向：非服务方（他人冒充 provider 身份行不符）→ 403", async () => {
    const res = await POST(makeReq("someone-else"));
    expect(res.status).toBe(403);
  });
});
