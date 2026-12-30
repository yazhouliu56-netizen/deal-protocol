import { describe, it, expect, vi } from "vitest";
import { mapReasonEnum, proposalCapForReason, settleDisputeByRatio } from "./proposal-settle";
import { autoVerdict } from "@/base/order/dispute";

vi.mock("@/lib/platform/config", () => ({
  getConfig: async () => ({ fees: { commissionRate: 0, channelRates: { wechat: 0, alipay: 0, stripe: 0 } } }),
}));

describe("proposalCapForReason（复用 base 规则上限）", () => {
  it("全责类原因上限 100，协商类 60，均摊 50，未映射走均摊", () => {
    expect(proposalCapForReason("对方未到场")).toBe(100);
    expect(proposalCapForReason("迟到二十分钟")).toBe(autoVerdict("late").money.type === "negotiate" ? 60 : -1);
    expect(proposalCapForReason("交付物损坏")).toBe(100);
    expect(proposalCapForReason("说不清原因")).toBe(50);
    expect(mapReasonEnum("结果与约定不符")).toBe("result-mismatch");
  });
});

/** 内存替身：按表记录 insert/update，select 返回预置行。 */
function makeSvc() {
  const store: Record<string, Array<Record<string, unknown>>> = {
    disputes: [{ id: "d1", contract_id: "ct1", status: "OPEN", initiator_id: "cust1", reason: "迟到二十分钟" }],
    contracts: [{ id: "ct1", customer_id: "cust1", provider_id: "prov1", amount: 200, fund_status: "HELD" }],
    payments: [],
    provider_wallets: [{ provider_id: "prov1", balance: 10 }],
    wallet_logs: [],
    transactions: [],
    split_records: [],
    notifications: [],
  };
  const chain = (table: string) => {
    const rows = store[table] ?? [];
    const c: Record<string, unknown> = {
      select: () => c,
      eq: () => c,
      like: () => c,
      in: () => c,
      order: () => c,
      limit: () => Promise.resolve({ data: rows, error: null }),
      maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      single: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      insert: (row: unknown) => {
        const arr = Array.isArray(row) ? row : [row];
        for (const r of arr) rows.push(r as Record<string, unknown>);
        return { select: () => ({ single: async () => ({ data: arr[0], error: null }) }), then: (res: (v: unknown) => void) => res({ error: null }) };
      },
      update: (patch: Record<string, unknown>) => {
        Object.assign(rows[0] ?? {}, patch);
        const up: Record<string, unknown> = {
          eq: () => up,
          in: () => up,
          select: () => Promise.resolve({ data: [rows[0]], error: null }),
          then: (res: (v: unknown) => void) => res({ error: null }),
        };
        return up;
      },
    };
    return c;
  };
  return { from: (t: string) => chain(t), _store: store };
}

describe("settleDisputeByRatio（和解接受原子结算）", () => {
  it("退 30%：需求方退款 ¥60，服务方实得 ¥140 入钱包，争议关闭、合同 SETTLED", async () => {
    const svc = makeSvc();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await settleDisputeByRatio(svc as any, "d1", 30, { source: "proposal", resolutionNote: "和解" });
    expect(r.refundYuan).toBe(60);
    expect(r.providerNetYuan).toBe(140);
    expect((svc._store.provider_wallets[0] as { balance: number }).balance).toBe(150);
    expect(svc._store.wallet_logs).toHaveLength(1);
    expect(svc._store.split_records).toHaveLength(2);
    expect(svc._store.disputes[0].status).toBe("RESOLVED");
    expect(svc._store.contracts[0].fund_status).toBe("SETTLED");
  });

  it("已结案争议拒绝二次结算", async () => {
    const svc = makeSvc();
    svc._store.disputes[0].status = "RESOLVED";
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(settleDisputeByRatio(svc as any, "d1", 30, { source: "admin", resolutionNote: "x" })).rejects.toThrow("ALREADY_RESOLVED");
  });
});
