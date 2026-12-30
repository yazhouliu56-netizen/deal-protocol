import { describe, it, expect, vi } from "vitest";
import { accrueCommissionSavedOnce } from "./service";

function svcWithRpc(result: number) {
  return {
    rpc: vi.fn(async () => ({ data: result, error: null })),
    from: () => { throw new Error("from 不应被调用（RPC 路径）"); },
  } as never;
}

describe("accrueCommissionSavedOnce（¥150 月封顶锁行累计）", () => {
  it("RPC 返回实际累计分（库内封顶收口）", async () => {
    const svc = svcWithRpc(1234);
    await expect(accrueCommissionSavedOnce(svc, "u1", 5000, "commission_saved:milestone:r1")).resolves.toBe(1234);
    expect((svc as never as { rpc: ReturnType<typeof vi.fn> }).rpc).toHaveBeenCalledWith(
      "accrue_commission_saved_once",
      { p_user_id: "u1", p_cents: 5000, p_marker: "commission_saved:milestone:r1" },
    );
  });

  it("封顶打满后 RPC 返回 0 → 不再累计", async () => {
    await expect(accrueCommissionSavedOnce(svcWithRpc(0), "u1", 5000, "k")).resolves.toBe(0);
  });

  it("金额非正直接返回 0 不调 RPC", async () => {
    const svc = svcWithRpc(100);
    await expect(accrueCommissionSavedOnce(svc, "u1", 0, "k")).resolves.toBe(0);
    expect((svc as never as { rpc: ReturnType<typeof vi.fn> }).rpc).not.toHaveBeenCalled();
  });
});
