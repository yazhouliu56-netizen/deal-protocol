import { describe, it, expect, vi } from "vitest";
import { creditWalletAtomic, debitWalletAtomic } from "./wallet-atomic";

function fakeSvc(rpcImpl: (fn: string, args: Record<string, unknown>) => unknown) {
  const chain: Record<string, unknown> = {
    select: () => chain,
    eq: () => chain,
    like: () => chain,
    limit: async () => ({ data: [], error: null }),
    maybeSingle: async () => ({ data: null, error: null }),
    insert: () => chain,
    update: () => chain,
    then: (res: (v: unknown) => void) => Promise.resolve({ data: [], error: null }).then(res),
  };
  return {
    rpc: vi.fn(rpcImpl),
    from: () => chain,
  } as never;
}

describe("creditWalletAtomic（原子入账）", () => {
  it("RPC 成功入账 → true 且参数含幂等键", async () => {
    const svc = fakeSvc(async () => ({ data: true, error: null }));
    const ok = await creditWalletAtomic(svc, "p1", 12345, {
      type: "milestone_payout", orderId: "c1", description: "（milestone:m1）放款", idempotencyKey: "milestone:m1",
    });
    expect(ok).toBe(true);
    expect((svc as never as { rpc: ReturnType<typeof vi.fn> }).rpc).toHaveBeenCalledWith("credit_wallet_once", expect.objectContaining({
      p_provider_id: "p1", p_cents: 12345, p_idempotency_key: "milestone:m1",
    }));
  });

  it("RPC 返回 false（幂等重放）→ false 不重复入账", async () => {
    const svc = fakeSvc(async () => ({ data: false, error: null }));
    await expect(creditWalletAtomic(svc, "p1", 100, {
      type: "x", description: "d", idempotencyKey: "k1",
    })).resolves.toBe(false);
  });

  it("金额非正 → 直接 false 不调 RPC", async () => {
    const svc = fakeSvc(async () => ({ data: true, error: null }));
    await expect(creditWalletAtomic(svc, "p1", 0, {
      type: "x", description: "d", idempotencyKey: "k1",
    })).resolves.toBe(false);
    expect((svc as never as { rpc: ReturnType<typeof vi.fn> }).rpc).not.toHaveBeenCalled();
  });
});

describe("debitWalletAtomic（原子扣款）", () => {
  it("余额不足 RPC 返回 false → false", async () => {
    const svc = fakeSvc(async () => ({ data: false, error: null }));
    await expect(debitWalletAtomic(svc, "p1", 99999, {
      type: "partner_split", description: "d", idempotencyKey: "k2",
    })).resolves.toBe(false);
  });
});
