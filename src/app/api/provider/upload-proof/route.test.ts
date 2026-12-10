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

  it("负向：非服务方（他人冒充 provider 身份行不符）→ 403", async () => {
    const res = await POST(makeReq("someone-else"));
    expect(res.status).toBe(403);
  });
});
