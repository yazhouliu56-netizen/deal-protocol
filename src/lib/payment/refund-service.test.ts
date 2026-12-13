import { describe, it, expect, vi, beforeEach } from "vitest";

const inserts: Array<Record<string, unknown>> = [];
let succeededRow: Record<string, unknown> | null = null;

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      if (table !== "payments") throw new Error(`unexpected ${table}`);
      const c: Record<string, unknown> = {
        select: () => c,
        eq: () => c,
        order: () => c,
        limit: () => c,
        maybeSingle: async () => ({ data: succeededRow, error: null }),
        insert: (row: Record<string, unknown>) => {
          inserts.push(row);
          return Promise.resolve({ error: null });
        },
        then: (res: (v: unknown) => void) => res({ data: succeededRow ? [succeededRow] : [], error: null }),
      };
      return c;
    },
  }),
}));

const { refundEscrow } = await import("./refund-service");

beforeEach(() => {
  inserts.length = 0;
  succeededRow = null;
});

describe("统一退款服务（模块4）", () => {
  it("mock 通道：生成退款流水号并落 REFUNDED 台账行", async () => {
    succeededRow = { id: "p1", channel: "mock", provider: "mock", provider_payment_id: "mock_pay_1", amount: 250 };
    const r = await refundEscrow({ contractId: "c1", amountYuan: 200, reason: "demand_cancel" });
    expect(r.ok).toBe(true);
    expect(r.refundRef).toMatch(/^mock_refund_/);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({ contract_id: "c1", status: "REFUNDED", amount: 200, channel: "mock" });
  });

  it("无成功付款行（未托管）→ skipped 不落账", async () => {
    const r = await refundEscrow({ contractId: "c1", amountYuan: 100 });
    expect(r.skipped).toBe(true);
    expect(inserts).toHaveLength(0);
  });

  it("金额非正 → skipped", async () => {
    const r = await refundEscrow({ contractId: "c1", amountYuan: 0 });
    expect(r.skipped).toBe(true);
    expect(inserts).toHaveLength(0);
  });
});
