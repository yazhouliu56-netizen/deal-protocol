import { describe, it, expect, vi, beforeEach } from "vitest";

const inserts: Array<Record<string, unknown>> = [];
const updates: Array<Record<string, unknown>> = [];
let paymentsRows: Array<Record<string, unknown>> = [];
let placeholderConflict = false;

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      if (table !== "payments") throw new Error(`unexpected ${table}`);
      const c: Record<string, unknown> = {
        select: () => c,
        eq: () => c,
        in: () => c,
        order: () => c,
        limit: () => c,
        maybeSingle: async () => {
          // 占位回查（冲突时）与占位 insert().select() 共用：占位插入成功返回新行
          if (placeholderConflict) return { data: { id: "ph-old", status: "REFUNDED", provider_payment_id: "mock_refund_x" }, error: null };
          return { data: { id: "ph1", status: "PENDING" }, error: null };
        },
        insert: (row: Record<string, unknown>) => {
          inserts.push(row);
          const chain: Record<string, unknown> = {
            select: () => chain,
            maybeSingle: async () => placeholderConflict
              ? { data: null, error: { code: "23505", message: "duplicate key" } }
              : { data: { id: "ph1", status: "PENDING" }, error: null },
            then: (res: (v: unknown) => void) => res({ data: { id: "ph1" }, error: null }),
          };
          return chain;
        },
        update: (patch: Record<string, unknown>) => {
          updates.push(patch);
          return c;
        },
        then: (res: (v: unknown) => void) => res({ data: paymentsRows, error: null }),
      };
      return c;
    },
  }),
}));

const { refundEscrow } = await import("./refund-service");

beforeEach(() => {
  inserts.length = 0;
  updates.length = 0;
  paymentsRows = [];
  placeholderConflict = false;
});

describe("统一退款服务（模块4 加固版）", () => {
  it("mock 通道：PENDING 占位 + 确定性流水号 + 回写 REFUNDED", async () => {
    paymentsRows = [{ id: "p1", channel: "mock", provider: "mock", provider_payment_id: "mock_pay_1", amount: 250, status: "SUCCEEDED" }];
    const r = await refundEscrow({ contractId: "c1", amountYuan: 200, reason: "demand_cancel", sourceKey: "demand_cancel:d1" });
    expect(r.ok).toBe(true);
    expect(r.refundRef).toMatch(/^mock_refund_[0-9a-f]{32}$/);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({ contract_id: "c1", status: "PENDING", amount: 200, channel: "mock" });
    expect(updates[0]).toMatchObject({ status: "REFUNDED", provider_payment_id: r.refundRef });
  });

  it("同 sourceKey 重放 → 确定性幂等号命中唯一索引走既有行（不重复退款）", async () => {
    paymentsRows = [{ id: "p1", channel: "mock", provider: "mock", provider_payment_id: "mock_pay_1", amount: 250, status: "SUCCEEDED" }];
    placeholderConflict = true;
    const r = await refundEscrow({ contractId: "c1", amountYuan: 200, sourceKey: "demand_cancel:d1" });
    expect(r.idempotent).toBe(true);
    expect(r.ok).toBe(true);
    expect(updates).toHaveLength(0);
  });

  it("累计超退拒绝：已退+本次 > 实收 → ok=false REFUND_EXCEEDS_AVAILABLE 不落占位", async () => {
    paymentsRows = [
      { id: "p1", channel: "mock", provider: "mock", provider_payment_id: "mock_pay_1", amount: 250, status: "SUCCEEDED" },
      { id: "p2", channel: "mock", provider: "mock", provider_payment_id: "mock_refund_old", amount: 200, status: "REFUNDED" },
    ];
    const r = await refundEscrow({ contractId: "c1", amountYuan: 100, sourceKey: "demand_cancel:d2" });
    expect(r.ok).toBe(false);
    expect(r.error).toBe("REFUND_EXCEEDS_AVAILABLE");
    expect(inserts).toHaveLength(0);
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
