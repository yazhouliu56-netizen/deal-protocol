import { describe, it, expect, beforeEach } from "vitest";
import { checkBuyerSanctionForDemand, evaluateBuyerSanctionTier } from "./buyer-sanctions";

type Row = Record<string, unknown>;

function makeSvc(stores: Record<string, Row[]>) {
  const builder = (table: string) => {
    const rows = (stores[table] ??= []);
    const eqs: Array<[string, unknown]> = [];
    let limitN: number | null = null;
    const matchVal = (r: Row, col: string): unknown => {
      if (col.startsWith("payload->>")) return (r.payload as Row | undefined)?.[col.slice("payload->>".length)];
      return r[col];
    };
    const filtered = () => {
      let out = rows.filter((r) => eqs.every(([c, v]) => matchVal(r, c) === v));
      if (limitN !== null) out = out.slice(0, limitN);
      return out;
    };
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (c: string, v: unknown) => { eqs.push([c, v]); return b; },
      order: () => b,
      limit: (n: number) => { limitN = n; return b; },
      then: (res: (v: unknown) => void) => res({ data: filtered(), error: null }),
    };
    return b;
  };
  return { from: (t: string) => builder(t) } as never;
}

const verdict = (action: string, complaintId = `c-${action}-${Math.random()}`) => ({
  event_type: "admin_verdict",
  payload: { action, complaint_id: complaintId, target_user: "buyer1" },
});
const abort = (provider: string) => ({
  event_type: "safety_abort",
  payload: { buyer_id: "buyer1", provider_id: provider },
});
const highComplaint = (id: string, reporter: string, extra: Record<string, unknown> = {}) => ({
  id, event_type: "complaint",
  payload: {
    target_user_id: "buyer1", category: "harassment_safety", severity: "high",
    verified_relation: true, reporter_id: reporter, ...extra,
  },
});

describe("evaluateBuyerSanctionTier 纯评估（第2-4B刀）", () => {
  it("dismiss 驳回件绝不计数 → normal", () => {
    const r = evaluateBuyerSanctionTier({
      verdicts: [{ action: "dismiss" }, { action: "dismiss" }],
      safetyAbortProviderIds: [],
      highRiskReporterIds: [],
    });
    expect(r.tier).toBe("normal");
    expect(r.penaltyCount).toBe(0);
  });

  it("仅 1 名服务者 safety_abort → normal（只双向隔离该人，不封雇主）", () => {
    const r = evaluateBuyerSanctionTier({ verdicts: [], safetyAbortProviderIds: ["p1"], highRiskReporterIds: [] });
    expect(r.tier).toBe("normal");
    expect(r.distinctRiskReporters).toBe(1);
  });

  it("同一服务者重复上报只计 1 人", () => {
    const r = evaluateBuyerSanctionTier({
      verdicts: [],
      safetyAbortProviderIds: ["p1", "p1", "p1"],
      highRiskReporterIds: ["p1"],
    });
    expect(r.tier).toBe("normal");
    expect(r.distinctRiskReporters).toBe(1);
  });

  it("2 名不同服务者（abort/高危投诉混合去重）→ online_only", () => {
    const r = evaluateBuyerSanctionTier({
      verdicts: [],
      safetyAbortProviderIds: ["p1"],
      highRiskReporterIds: ["p2"],
    });
    expect(r.tier).toBe("online_only");
    expect(r.distinctRiskReporters).toBe(2);
  });

  it("1 次 warn → online_only；suspend/ban 或 2 次惩罚 → suspended；3 名不同服务者 → suspended", () => {
    expect(evaluateBuyerSanctionTier({ verdicts: [{ action: "warn" }], safetyAbortProviderIds: [], highRiskReporterIds: [] }).tier).toBe("online_only");
    expect(evaluateBuyerSanctionTier({ verdicts: [{ action: "warn" }, { action: "warn" }], safetyAbortProviderIds: [], highRiskReporterIds: [] }).tier).toBe("suspended");
    expect(evaluateBuyerSanctionTier({ verdicts: [{ action: "suspend" }], safetyAbortProviderIds: [], highRiskReporterIds: [] }).tier).toBe("suspended");
    expect(evaluateBuyerSanctionTier({ verdicts: [{ action: "ban" }], safetyAbortProviderIds: [], highRiskReporterIds: [] }).tier).toBe("suspended");
    expect(evaluateBuyerSanctionTier({ verdicts: [], safetyAbortProviderIds: ["p1", "p2"], highRiskReporterIds: ["p3"] }).tier).toBe("suspended");
  });
});

describe("checkBuyerSanctionForDemand DB 检查（第2-4B刀）", () => {
  let stores: Record<string, Row[]>;
  beforeEach(() => { stores = { evidence_log: [] }; });

  it("dismiss 结案的高危投诉不计入未决高危（被诬告正常老人不受牵连）→ normal", async () => {
    stores.evidence_log = [
      highComplaint("cmp1", "p1"),
      { event_type: "admin_verdict", payload: { action: "dismiss", complaint_id: "cmp1", target_user: "buyer1" } },
      verdict("dismiss", "cmp-other"),
    ];
    const svc = makeSvc(stores);
    const r = await checkBuyerSanctionForDemand(svc, "buyer1", { bizParams: {} });
    expect(r.tier).toBe("normal");
    expect(r.blocked).toBe(false);
  });

  it("2 名 abort → online_only：拦上门(403 BUYER_ONSITE_RESTRICTED)、放行纯线上", async () => {
    stores.evidence_log = [abort("p1"), abort("p2"), abort("p1")];
    const svc = makeSvc(stores);

    const onsite = await checkBuyerSanctionForDemand(svc, "buyer1", { bizParams: { onlineOnly: false } });
    expect(onsite.tier).toBe("online_only");
    expect(onsite.blocked).toBe(true);
    expect(onsite.code).toBe("BUYER_ONSITE_RESTRICTED");
    expect(onsite.status).toBe(403);

    const online = await checkBuyerSanctionForDemand(svc, "buyer1", { bizParams: { onlineOnly: true } });
    expect(online.tier).toBe("online_only");
    expect(online.blocked).toBe(false);
  });

  it("warn 裁决 → online_only 拦上门；suspend → suspended 拦全部（含纯线上）", async () => {
    stores.evidence_log = [verdict("warn")];
    const svc = makeSvc(stores);
    const warned = await checkBuyerSanctionForDemand(svc, "buyer1", {});
    expect(warned.tier).toBe("online_only");
    expect(warned.blocked).toBe(true);

    stores.evidence_log = [verdict("suspend")];
    const suspended = await checkBuyerSanctionForDemand(svc, "buyer1", { bizParams: { onlineOnly: true } });
    expect(suspended.tier).toBe("suspended");
    expect(suspended.blocked).toBe(true);
    expect(suspended.code).toBe("BUYER_ORDER_SUSPENDED");
  });

  it("未决已核实高危投诉按不同 reporter 去重计数（未核实/低危不计）", async () => {
    stores.evidence_log = [
      highComplaint("cmp1", "p1"),
      highComplaint("cmp2", "p1"),
      highComplaint("cmp3", "p2", { verified_relation: false }),
      highComplaint("cmp4", "p3", { severity: "normal" }),
      highComplaint("cmp5", "p4", { category: "service_breach" }),
    ];
    const svc = makeSvc(stores);
    const r = await checkBuyerSanctionForDemand(svc, "buyer1", {});
    // 仅 cmp1/cmp2 同一 reporter 去重后 1 人 → normal
    expect(r.tier).toBe("normal");
    expect(r.distinctRiskReporters).toBe(1);
  });

  it("DB 异常 fail-open：normal 不误堵正常发单", async () => {
    const svc = { from: () => { throw new Error("db down"); } } as never;
    const r = await checkBuyerSanctionForDemand(svc, "buyer1", {});
    expect(r.tier).toBe("normal");
    expect(r.blocked).toBe(false);
    expect(r.failOpen).toBe(true);
  });
});
