/** 3B Task4：escrow 直付后门封死——任何请求一律 410。 */
import { describe, it, expect, vi } from "vitest";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}));

const { POST } = await import("./route");

describe("POST /api/payment/escrow · 已废除", () => {
  it("任意请求 → 410 ESCROW_VIA_CONTRACT_ONLY", async () => {
    const res = await (POST as unknown as (r: Request) => Promise<{ status: number; json: () => Promise<{ error: string }> }>)(
      new Request("http://localhost:3000/api/payment/escrow", {
        method: "POST",
        body: JSON.stringify({ orderId: "d-1" }),
      }),
    );
    const json = (await res.json()) as { error: string };
    expect(res.status).toBe(410);
    expect(json.error).toBe("ESCROW_VIA_CONTRACT_ONLY");
  });
});
