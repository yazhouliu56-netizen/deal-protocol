import { describe, expect, it, vi } from "vitest";

const captured: { updates: Array<Record<string, unknown>>; logs: Array<Record<string, unknown>> } = {
  updates: [],
  logs: [],
};

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const rows: Record<string, Record<string, unknown>> = {
        protocols: { demander_id: "buyer-1", provider_id: "provider-1" },
        profiles: { referrer_id: "referrer-1" },
        provider_wallets: { balance: 100 },
      };
      const b: Record<string, unknown> = {
        select: () => b,
        eq: () => b,
        single: async () => ({ data: rows[table] ?? null, error: null }),
        update: (row: Record<string, unknown>) => ({
          eq: async () => {
            captured.updates.push(row);
            return { error: null };
          },
        }),
        insert: async (row: Record<string, unknown>) => {
          captured.logs.push(row);
          return { error: null };
        },
      };
      return b;
    },
  }),
}));

vi.mock("@/modules/m11-evidence-log/evidence-chain", () => ({
  appendEvidence: async () => ({ id: "ev-ref-1" }),
}));

import { processReferralCommission } from "./referral-service";

describe("批14 推荐佣金 processReferralCommission", () => {
  it("平台费 10% 奖励邀请人并入钱包 + 流水落账", async () => {
    captured.updates.length = 0;
    captured.logs.length = 0;
    const res = await processReferralCommission("proto-1", 200);
    expect(res.rewarded).toBe(true);
    expect(res.referrerId).toBe("referrer-1");
    expect(res.rewardAmount).toBe(20);
    expect(captured.updates[0]?.balance).toBe(120);
    expect(captured.logs[0]?.type).toBe("REFERRAL_REWARD");
    expect(captured.logs[0]?.amount).toBe(20);
  });

  it("平台费为零不发放", async () => {
    const res = await processReferralCommission("proto-1", 0);
    expect(res.rewarded).toBe(false);
  });
});
