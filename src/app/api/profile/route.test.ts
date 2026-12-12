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
  withAuth: (fn: (req: Request, user: { id: string; email?: string | null }, ...a: unknown[]) => unknown) => fn,
}));

const updateUser = vi.fn(async () => ({ error: null }));
const profileUpdates: Array<Record<string, unknown>> = [];
let passwordSetAt: string | null = null;

function chain() {
  const c: Record<string, unknown> = {
    select: () => c,
    eq: () => c,
    maybeSingle: async () => ({ data: { password_set_at: passwordSetAt }, error: null }),
    single: async () => ({ data: { id: "u1" }, error: null }),
    then: (res: (v: unknown) => void) => res({ data: { id: "u1" }, error: null }),
  };
  c.update = (row: Record<string, unknown>) => {
    profileUpdates.push(row);
    return c;
  };
  return c;
}

vi.mock("@/lib/supabase-route-client", () => ({
  getRouteClient: async () => ({
    from: () => chain(),
    auth: { updateUser, signInWithPassword: async () => ({ error: null }) },
  }),
}));

const { PATCH, isSmsDefaultEmail } = await import("./route");

function patchReq(body: Record<string, unknown>) {
  return new Request("http://local/api/profile", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  updateUser.mockClear();
  profileUpdates.length = 0;
  passwordSetAt = null;
});

describe("短信默认账号首次设密边界（模块1）", () => {
  it("isSmsDefaultEmail：仅 @sms.local 合成邮箱为 true", () => {
    expect(isSmsDefaultEmail("13000000001@sms.local")).toBe(true);
    expect(isSmsDefaultEmail("user@example.com")).toBe(false);
    expect(isSmsDefaultEmail(null)).toBe(false);
    expect(isSmsDefaultEmail("fake@sms.local.evil.test")).toBe(false);
  });

  it("@sms.local 且从未设密 → 免原密码设密成功并落 password_set_at", async () => {
    const res = await PATCH(
      patchReq({ newPassword: "newpass123", firstSetPassword: true }),
      { id: "u1", email: "13000000001@sms.local" },
    );
    expect(res.status).toBe(200);
    expect(updateUser).toHaveBeenCalledWith({ password: "newpass123" });
    expect(profileUpdates.some((u) => typeof u.password_set_at === "string")).toBe(true);
  });

  it("普通邮箱账号冒用 firstSetPassword → 403 且绝不调 updateUser", async () => {
    const res = await PATCH(
      patchReq({ newPassword: "newpass123", firstSetPassword: true }),
      { id: "u1", email: "real@example.com" },
    );
    expect(res.status).toBe(403);
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("已设密过的 @sms.local 账号再走首次设密 → 400 拒绝（转正常改密）", async () => {
    passwordSetAt = "2026-12-01T00:00:00Z";
    const res = await PATCH(
      patchReq({ newPassword: "newpass123", firstSetPassword: true }),
      { id: "u1", email: "13000000001@sms.local" },
    );
    expect(res.status).toBe(400);
    expect(updateUser).not.toHaveBeenCalled();
  });

  it("预设头像白名单外的值 → 400", async () => {
    const res = await PATCH(
      patchReq({ avatar_preset: "not-a-preset" }),
      { id: "u1", email: "13000000001@sms.local" },
    );
    expect(res.status).toBe(400);
  });
});
