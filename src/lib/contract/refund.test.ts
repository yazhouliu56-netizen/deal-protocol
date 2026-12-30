import { describe, it, expect, vi, beforeEach } from "vitest";

const refundEscrowMock = vi.fn(async (..._args: unknown[]) => ({ ok: true, refundRef: "mock_refund_x", channel: "mock", amountYuan: 0 }));
const creditWalletAtomicMock = vi.fn(async (..._args: unknown[]) => true);
let paymentsRows: Array<Record<string, unknown>> = [];

vi.mock("@/lib/payment/refund-service", () => ({
  refundEscrow: (...a: unknown[]) => refundEscrowMock(...a),
}));
vi.mock("@/lib/wallet/wallet-atomic", () => ({
  creditWalletAtomic: (...a: unknown[]) => creditWalletAtomicMock(...a),
}));
vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: () => {
      const c: Record<string, unknown> = {
        select: () => c,
        eq: () => c,
        in: () => c,
        insert: () => Promise.resolve({ error: null }),
        then: (res: (v: unknown) => void) => res({ data: paymentsRows, error: null }),
      };
      return c;
    },
  }),
}));

const { createRefundTransactions } = await import("./refund");

beforeEach(() => {
  refundEscrowMock.mockClear();
  creditWalletAtomicMock.mockClear();
  paymentsRows = [{ amount: 200, status: "SUCCEEDED", provider_payment_id: "mock_pay_1" }];
});

describe("createRefundTransactions 整数分守恒", () => {
  it("provider+customer 超托管净额 → 抛错且不打任何腿", async () => {
    await expect(
      createRefundTransactions("c1", "cust1", "prov1", { provider: 150, customer: 100 }, "DISPUTE_REFUND", { sourceKey: "k1" }),
    ).rejects.toThrow("REFUND_EXCEEDS_ESCROW");
    expect(refundEscrowMock).not.toHaveBeenCalled();
    expect(creditWalletAtomicMock).not.toHaveBeenCalled();
  });

  it("恰等于托管净额 → 客户走原路退款、服务方原子入账（分精确）", async () => {
    await createRefundTransactions("c1", "cust1", "prov1", { provider: 140, customer: 60 }, "DISPUTE_REFUND", { sourceKey: "dispute_auto:d1" });
    expect(refundEscrowMock).toHaveBeenCalledWith(expect.objectContaining({
      contractId: "c1", amountYuan: 60, sourceKey: "dispute_auto:d1:customer",
    }));
    expect(creditWalletAtomicMock).toHaveBeenCalledWith(
      expect.anything(), "prov1", 14000,
      expect.objectContaining({ idempotencyKey: "dispute_auto:d1:provider" }),
    );
  });

  it("已退占用计入净额：剩余额度不足拒绝", async () => {
    paymentsRows = [
      { amount: 200, status: "SUCCEEDED", provider_payment_id: "mock_pay_1" },
      { amount: 150, status: "REFUNDED", provider_payment_id: "mock_refund_old" },
    ];
    await expect(
      createRefundTransactions("c1", "cust1", "prov1", { provider: 40, customer: 20 }, "REFUND", { sourceKey: "k2" }),
    ).rejects.toThrow("REFUND_EXCEEDS_ESCROW");
  });

  it("无托管净额（无已收款）→ 拒绝（不再凭空印钱）", async () => {
    paymentsRows = [];
    await expect(
      createRefundTransactions("c1", "cust1", "prov1", { provider: 10, customer: 0 }, "REFUND", { sourceKey: "k3" }),
    ).rejects.toThrow("REFUND_NO_ESCROW");
  });
});
