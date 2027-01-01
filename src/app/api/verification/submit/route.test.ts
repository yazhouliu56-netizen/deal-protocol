import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

let currentUser: { id: string } | null = null;
vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }, ...a: unknown[]) => unknown) =>
    (req: Request, ctx?: unknown) =>
      currentUser
        ? fn(req, currentUser, ctx)
        : ({ status: 401, json: async () => ({ error: "Unauthorized" }) } as never),
}));

vi.mock("@/base/platform/realname-verify", () => ({
  verifyThreeElements: async () => ({ ok: true }),
  verifyFaceLiveness: async () => ({ ok: true }),
}));
vi.mock("@/lib/pii-key", () => ({ ensurePiiKeyConfigured: () => true }));
vi.mock("@/base/safe/pii-crypto", () => ({ encryptPII: () => "enc-cipher" }));
vi.mock("@/lib/gang-rules", () => ({ findIdCollision: async () => false }));

type Row = Record<string, unknown>;
const profileRow: Row = {
  verification_status: "pending", phone: "13800138000", phone_verified_at: "2026-09-01T00:00:00Z",
  verification_id_number: null, id_number_hash: null, face_image_url: null, face_verified_at: null,
};
const updatePayloads: Row[] = [];
let updateErrorQueue: Array<{ code: string; message: string } | null> = [];

function chain(table: string) {
  const c: Record<string, unknown> = {
    select: () => c,
    eq: () => c,
    single: async () => ({ data: table === "profiles" ? profileRow : null, error: null }),
    maybeSingle: async () => ({ data: table === "profiles" ? profileRow : null, error: null }),
    update: (row: Row) => {
      updatePayloads.push(row);
      return {
        eq: async () => ({ error: updateErrorQueue.length > 0 ? updateErrorQueue.shift() : null }),
      };
    },
  };
  return c;
}

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: (t: string) => chain(t) }),
}));

const { POST } = await import("./route");

function req(body: Record<string, unknown>) {
  return new Request("http://x/api/verification/submit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

let userSeq = 0;
beforeEach(() => {
  userSeq += 1;
  currentUser = { id: `user-${userSeq}` };
  updatePayloads.length = 0;
  updateErrorQueue = [];
  profileRow.verification_status = "pending";
  profileRow.verification_id_number = null;
  profileRow.face_verified_at = null;
});

describe("POST verification/submit verified_gender 派生（第2-4A刀）", () => {
  it("第17位奇数派生 male 并随 profiles 更新写入，且响应不泄身份证原号", async () => {
    const idNumber = "110101199001011237"; // 第17位=3（奇）→ male
    const res = (await POST(req({
      realName: "张三", idNumber, faceImageUrl: "https://example.com/face.jpg",
    }))) as { status: number; json: () => Promise<Record<string, unknown>> };
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("approved");
    expect(updatePayloads).toHaveLength(1);
    expect(updatePayloads[0].verified_gender).toBe("male");
    expect(JSON.stringify(body)).not.toContain(idNumber);
    expect(JSON.stringify(updatePayloads[0])).not.toContain(idNumber);
  });

  it("第17位偶数派生 female", async () => {
    const idNumber = "110101199001011229"; // 第17位=2（偶）→ female
    const res = (await POST(req({
      realName: "李四", idNumber, faceImageUrl: "https://example.com/face.jpg",
    }))) as { status: number; json: () => Promise<Record<string, unknown>> };
    expect(res.status).toBe(200);
    expect(updatePayloads[0].verified_gender).toBe("female");
    expect(JSON.stringify(await res.json())).not.toContain(idNumber);
  });

  it("verified_gender 列缺失（42703）时降级重试不阻断实名主流程", async () => {
    updateErrorQueue = [{ code: "42703", message: "column verified_gender does not exist" }, null];
    const idNumber = "110101199001011237";
    const res = (await POST(req({
      realName: "张三", idNumber, faceImageUrl: "https://example.com/face.jpg",
    }))) as { status: number; json: () => Promise<Record<string, unknown>> };
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("approved");
    expect(updatePayloads).toHaveLength(2);
    expect(updatePayloads[0].verified_gender).toBe("male");
    expect("verified_gender" in updatePayloads[1]).toBe(false);
    expect(updatePayloads[1].verification_status).toBe("approved");
  });

  it("verified_gender 列缺失（真实 PostgREST PGRST204）时降级重试不阻断实名主流程", async () => {
    updateErrorQueue = [
      { code: "PGRST204", message: "Could not find the 'verified_gender' column of 'profiles' in the schema cache" },
      null,
    ];
    const idNumber = "110101199001011237";
    const res = (await POST(req({
      realName: "张三", idNumber, faceImageUrl: "https://example.com/face.jpg",
    }))) as { status: number; json: () => Promise<Record<string, unknown>> };
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("approved");
    expect(updatePayloads).toHaveLength(2);
    expect(updatePayloads[0].verified_gender).toBe("male");
    expect("verified_gender" in updatePayloads[1]).toBe(false);
    expect(updatePayloads[1].verification_status).toBe("approved");
  });

  it("其他列 PGRST204 缺失不误吞（不重试、如实 500）", async () => {
    updateErrorQueue = [
      { code: "PGRST204", message: "Could not find the 'avatar_url' column of 'profiles' in the schema cache" },
    ];
    const idNumber = "110101199001011237";
    const res = (await POST(req({
      realName: "张三", idNumber, faceImageUrl: "https://example.com/face.jpg",
    }))) as { status: number; json: () => Promise<Record<string, unknown>> };
    expect(res.status).toBe(500);
    expect(updatePayloads).toHaveLength(1);
    expect(updatePayloads[0].verified_gender).toBe("male");
  });
});
