import { describe, expect, it } from "vitest";
import {
  evaluateProxyPay,
  findProxyPayerForContract,
  resolveProxyPayEligibility,
  type ProxyPayInput,
} from "./proxy-pay";

type Row = Record<string, unknown>;

function base(over: Partial<ProxyPayInput> = {}): ProxyPayInput {
  return {
    actorId: "child-1", customerId: "elder-1", accountGroupId: "g1",
    actorRole: "payer_admin", actorIsOwner: false,
    customerIsMember: true, customerIsOwner: false,
    fundStatus: "PENDING_HELD", negotiationStatus: "LOCKED",
    ...over,
  };
}

describe("evaluateProxyPay 纯判定", () => {
  it("户主代付管理员 + 长辈同组 + 待托管 → 可代付", () => {
    expect(evaluateProxyPay(base()).eligible).toBe(true);
    expect(evaluateProxyPay(base()).reason).toBe("ELIGIBLE");
  });
  it("本人付款 → SELF_PAY（非代理，不走代付链）", () => {
    const r = evaluateProxyPay(base({ actorId: "elder-1" }));
    expect(r.eligible).toBe(false); expect(r.reason).toBe("SELF_PAY"); expect(r.isProxy).toBe(false);
  });
  it("无家庭归因 → NO_GROUP；长辈不在组内 → CUSTOMER_NOT_IN_GROUP", () => {
    expect(evaluateProxyPay(base({ accountGroupId: null })).reason).toBe("NO_GROUP");
    expect(evaluateProxyPay(base({ customerIsMember: false })).reason).toBe("CUSTOMER_NOT_IN_GROUP");
    // 长辈即户主时同组兜底放行
    expect(evaluateProxyPay(base({ customerIsMember: false, customerIsOwner: true })).eligible).toBe(true);
  });
  it("非代付角色（长辈成员/协同人/已离组）→ ACTOR_NOT_PAYER；户主 owner 兜底放行", () => {
    expect(evaluateProxyPay(base({ actorRole: "elder_member" })).reason).toBe("ACTOR_NOT_PAYER");
    expect(evaluateProxyPay(base({ actorRole: "co_manager" })).reason).toBe("ACTOR_NOT_PAYER");
    expect(evaluateProxyPay(base({ actorRole: null })).reason).toBe("ACTOR_NOT_PAYER");
    expect(evaluateProxyPay(base({ actorRole: null, actorIsOwner: true })).eligible).toBe(true);
  });
  it("第2B增项：payableFundStatuses=['HELD'] 时已托管合同可代付补款，主托管口径不变", () => {
    expect(evaluateProxyPay(base({ fundStatus: "HELD", payableFundStatuses: ["HELD"] })).eligible).toBe(true);
    expect(evaluateProxyPay(base({ fundStatus: "PENDING_HELD", payableFundStatuses: ["HELD"] })).reason).toBe("NOT_PAYABLE");
    expect(evaluateProxyPay(base({ fundStatus: "HELD", payableFundStatuses: ["HELD"], actorRole: "co_manager" })).reason).toBe("ACTOR_NOT_PAYER");
  });
  it("已托管/已结算/待确认/作废 → 状态拦截（不可重复代付）", () => {
    expect(evaluateProxyPay(base({ fundStatus: "HELD" })).reason).toBe("NOT_PAYABLE");
    expect(evaluateProxyPay(base({ fundStatus: "SETTLED" })).reason).toBe("NOT_PAYABLE");
    expect(evaluateProxyPay(base({ negotiationStatus: "PENDING_COUNTERPARTY_CONFIRM" })).reason).toBe("NEGOTIATION_PENDING");
    expect(evaluateProxyPay(base({ negotiationStatus: "VOIDED" })).reason).toBe("VOIDED");
    expect(evaluateProxyPay(base({ fundStatus: "PENDING", negotiationStatus: "DRAFT" })).eligible).toBe(true);
  });
});

/** 极简 supabase 打桩：只支持本模块用到的 select/eq/order/limit/maybeSingle/then。 */
function makeSvc(seed: Record<string, Row[]>) {
  const stores: Record<string, Row[]> = {};
  for (const [k, v] of Object.entries(seed)) stores[k] = v.map((r) => ({ ...r }));
  const from = (table: string) => {
    const filters: Array<{ col: string; val: unknown }> = [];
    let limitN: number | null = null;
    const rows = () => (stores[table] ?? []).filter((r) => filters.every((f) => r[f.col] === f.val));
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (c: string, v: unknown) => { filters.push({ col: c, val: v }); return b; },
      order: () => b,
      limit: (n: number) => { limitN = n; return b; },
      maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      single: async () => ({ data: rows()[0] ?? null, error: null }),
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
        Promise.resolve({ data: limitN != null ? rows().slice(0, limitN) : rows(), error: null }).then(res, rej),
    };
    return b;
  };
  return { from } as never;
}

const G1 = {
  group_members: [
    { group_id: "g1", user_id: "elder-1", member_role: "elder_member" },
    { group_id: "g1", user_id: "child-1", member_role: "payer_admin" },
    { group_id: "g1", user_id: "sib-1", member_role: "co_manager" },
    { group_id: "g2", user_id: "outsider-1", member_role: "payer_admin" },
  ],
  account_groups: [{ id: "g1", owner_user_id: "child-1" }],
};

describe("resolveProxyPayEligibility 服务端解析", () => {
  it("同家庭户主成功放行；跨家庭 payer_admin（g2）被拒", async () => {
    const svc = makeSvc(G1);
    const ok = await resolveProxyPayEligibility(svc, { actorId: "child-1", customerId: "elder-1", accountGroupId: "g1", fundStatus: "PENDING_HELD", negotiationStatus: "DRAFT" });
    expect(ok.eligible).toBe(true);
    const cross = await resolveProxyPayEligibility(svc, { actorId: "outsider-1", customerId: "elder-1", accountGroupId: "g1", fundStatus: "PENDING_HELD" });
    expect(cross.eligible).toBe(false); expect(cross.reason).toBe("ACTOR_NOT_PAYER");
  });
  it("协同人/已离组被拒；合同无家庭归因被拒；已托管被拒", async () => {
    const svc = makeSvc(G1);
    expect((await resolveProxyPayEligibility(svc, { actorId: "sib-1", customerId: "elder-1", accountGroupId: "g1", fundStatus: "PENDING_HELD" })).reason).toBe("ACTOR_NOT_PAYER");
    expect((await resolveProxyPayEligibility(svc, { actorId: "left-1", customerId: "elder-1", accountGroupId: "g1", fundStatus: "PENDING_HELD" })).reason).toBe("ACTOR_NOT_PAYER");
    expect((await resolveProxyPayEligibility(svc, { actorId: "child-1", customerId: "elder-1", accountGroupId: null, fundStatus: "PENDING_HELD" })).reason).toBe("NO_GROUP");
    expect((await resolveProxyPayEligibility(svc, { actorId: "child-1", customerId: "elder-1", accountGroupId: "g1", fundStatus: "HELD" })).reason).toBe("NOT_PAYABLE");
  });
  it("findProxyPayerForContract 反查代付授权审计；无记录回 null", async () => {
    const svc = makeSvc({
      contract_events: [
        { contract_id: "c-1", action: "PAYMENT_PROXY_AUTHORIZED", actor_id: "child-1", metadata: JSON.stringify({ paidBy: "child-1", customerId: "elder-1", groupId: "g1" }) },
        { contract_id: "c-2", action: "pay", actor_id: "elder-9", metadata: "{}" },
      ],
    });
    expect(await findProxyPayerForContract(svc, "c-1")).toEqual({ paidBy: "child-1", customerId: "elder-1", groupId: "g1" });
    expect(await findProxyPayerForContract(svc, "c-2")).toBeNull();
    expect(await findProxyPayerForContract(svc, "ghost")).toBeNull();
  });
  it("第2B增项反查：按addendumId严格过滤审计（主托管审计不串单）", async () => {
    const svc = makeSvc({
      contract_events: [
        { contract_id: "c-1", action: "PAYMENT_PROXY_AUTHORIZED", actor_id: "child-1", metadata: JSON.stringify({ paidBy: "child-1", customerId: "elder-1", groupId: "g1" }) },
        { contract_id: "c-1", action: "PAYMENT_PROXY_AUTHORIZED", actor_id: "child-9", metadata: JSON.stringify({ paidBy: "child-9", customerId: "elder-1", groupId: "g1", addendumId: "ad-1" }) },
      ],
    });
    expect(await findProxyPayerForContract(svc, "c-1", "ad-1")).toEqual({ paidBy: "child-9", customerId: "elder-1", groupId: "g1", addendumId: "ad-1" });
    expect(await findProxyPayerForContract(svc, "c-1", "ad-other")).toBeNull();
  });
});
