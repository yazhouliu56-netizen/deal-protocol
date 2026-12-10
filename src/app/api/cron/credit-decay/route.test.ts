/**
 * Phase0 F-02：credit-decay cron 必须走 CRON_SECRET 自证节拍——
 * 无/错密钥 401 且不执行衰减；正确 Bearer 才放行。
 */
import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

const decayMock = vi.fn();
vi.mock("@/modules/m07-credit/credit-engine", () => ({
  applyBulkCreditDecay: (...args: unknown[]) => decayMock(...args),
}));

vi.mock("@/lib/track-metric", () => ({
  trackMetric: () => {},
}));

const savedSecret = process.env.CRON_SECRET;
process.env.CRON_SECRET = "test-cron-secret";

const { GET } = await import("./route");

afterAll(() => {
  if (savedSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = savedSecret;
});

function reqWith(auth?: string): Request {
  return new Request("http://localhost:3000/api/cron/credit-decay", {
    method: "GET",
    headers: auth ? { authorization: auth } : {},
  });
}

describe("GET /api/cron/credit-decay · Phase0 F-02 密钥门禁", () => {
  beforeEach(() => {
    decayMock.mockReset();
    decayMock.mockResolvedValue({ processed: 3, decayed: 1 });
  });

  it("无 Authorization → 401 且不执行衰减", async () => {
    const res = await GET(reqWith());
    expect(res.status).toBe(401);
    expect(decayMock).not.toHaveBeenCalled();
  });

  it("错误 Bearer → 401 且不执行衰减", async () => {
    const res = await GET(reqWith("Bearer wrong-secret"));
    expect(res.status).toBe(401);
    expect(decayMock).not.toHaveBeenCalled();
  });

  it("正确 CRON_SECRET → 200 执行衰减", async () => {
    const res = await GET(reqWith("Bearer test-cron-secret"));
    const json = (await res.json()) as { success: boolean; processed: number; decayed: number };
    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.processed).toBe(3);
    expect(json.decayed).toBe(1);
    expect(decayMock).toHaveBeenCalledTimes(1);
  });
});
