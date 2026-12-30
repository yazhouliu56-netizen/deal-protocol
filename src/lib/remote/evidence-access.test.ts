import { describe, it, expect } from "vitest";
import { getEvidenceAccess, RemoteError } from "./service";

function fakeSvc(contract: Record<string, unknown>, member: boolean) {
  const makeChain = (row: unknown) => {
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({ data: row, error: null }),
    };
    return chain;
  };
  return {
    from: (table: string) => {
      if (table === "contracts") return makeChain(contract);
      if (table === "group_members") return makeChain(member ? { user_id: "x" } : null);
      throw new Error(`unexpected table ${table}`);
    },
  } as never;
}

const contract = {
  id: "c1", customer_id: "cust-1", provider_id: "prov-1", account_group_id: "g1",
  amount: 100, fund_status: "HELD", terms: {}, paused_at: null, auto_complete_at: null, created_at: null,
};

describe("getEvidenceAccess 授权（第三方 403）", () => {
  it("当事方（买家/服务方）可读", async () => {
    await expect(getEvidenceAccess(fakeSvc(contract, false), "c1", "cust-1")).resolves.toMatchObject({ contractId: "c1" });
    await expect(getEvidenceAccess(fakeSvc(contract, false), "c1", "prov-1")).resolves.toMatchObject({ contractId: "c1" });
  });

  it("家庭授权成员可读，管理员可读", async () => {
    await expect(getEvidenceAccess(fakeSvc(contract, true), "c1", "family-1")).resolves.toMatchObject({ contractId: "c1" });
    await expect(
      getEvidenceAccess(fakeSvc(contract, false), "c1", "admin-1", { isAdmin: true }),
    ).resolves.toMatchObject({ contractId: "c1" });
  });

  it("无关第三方 → FORBIDDEN 403", async () => {
    await expect(getEvidenceAccess(fakeSvc(contract, false), "c1", "stranger-1")).rejects.toMatchObject({
      code: "FORBIDDEN", status: 403,
    } satisfies Partial<RemoteError>);
  });
});
