// @vitest-environment node
/** 第1B刀拒单路由考卷：401 / Wave1 成功推进 / 幂等重放 / 非候选透传 / 异常 500。 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

const recordMock = vi.fn();
const advanceMock = vi.fn();
vi.mock("@/lib/dispatch/wave-dispatch", () => ({
  recordDispatchDecline: (...args: unknown[]) => recordMock(...args),
  maybeAdvanceWave2: (...args: unknown[]) => advanceMock(...args),
}));

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({ from: vi.fn() }),
}));

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }, ...rest: unknown[]) => unknown) =>
    async (req: Request, ...rest: unknown[]) => {
      const uid = req.headers.get("x-test-user");
      if (!uid) return { status: 401, json: async () => ({ error: "Unauthorized" }) };
      return fn(req, { id: uid }, ...rest);
    },
}));

const { POST } = await import("./route");
const handler = POST as unknown as (
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) => Promise<{ status: number; json: () => Promise<Record<string, unknown>> }>;

function call(userId: string | null, demandId = "dem-1") {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (userId) headers["x-test-user"] = userId;
  return handler(
    new Request(`http://localhost/api/demands/${demandId}/decline`, { method: "POST", headers }),
    { params: Promise.resolve({ id: demandId }) },
  );
}

beforeEach(() => {
  recordMock.mockReset();
  advanceMock.mockReset();
});

describe("POST /api/demands/[id]/decline（第1B刀）", () => {
  it("未登录 → 401 且不调用拒单逻辑", async () => {
    const res = await call(null);
    expect(res.status).toBe(401);
    expect(recordMock).not.toHaveBeenCalled();
  });

  it("Wave1 拒单成功 → 联动提前推 Wave2 并回 wave2Advanced", async () => {
    recordMock.mockResolvedValue({ recorded: true, reason: "ok" });
    advanceMock.mockResolvedValue(true);
    const res = await call("prov-b");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true, recorded: true, wave2Advanced: true });
    expect(recordMock).toHaveBeenCalledWith(expect.anything(), "dem-1", "prov-b");
    expect(advanceMock).toHaveBeenCalledWith(expect.anything(), "dem-1");
  });

  it("重复拒单幂等（already_declined）→ ok 且不再推进", async () => {
    recordMock.mockResolvedValue({ recorded: true, reason: "already_declined" });
    const res = await call("prov-b");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true, recorded: true, wave2Advanced: false });
    expect(advanceMock).not.toHaveBeenCalled();
  });

  it("非 Wave1 候选 → ok 但 recorded=false 并透传 reason", async () => {
    recordMock.mockResolvedValue({ recorded: false, reason: "not_wave1_candidate" });
    const res = await call("prov-b");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      ok: true, recorded: false, reason: "not_wave1_candidate", wave2Advanced: false,
    });
    expect(advanceMock).not.toHaveBeenCalled();
  });

  it("库异常 → 500 DECLINE_FAILED", async () => {
    recordMock.mockRejectedValue(new Error("db down"));
    const res = await call("prov-b");
    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toMatchObject({ ok: false, error: "db down", code: "DECLINE_FAILED" });
  });
});
