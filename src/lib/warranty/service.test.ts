import { describe, expect, it } from "vitest";
import {
  confirmClaimCompletion,
  createWarrantyClaim,
  decideDisputedClaim,
  expireClaimIfOverdue,
  respondToClaim,
  submitClaimProof,
  type WarrantyClaimRow,
  type WarrantyContractLike,
} from "./service";

type Row = Record<string, unknown>;

/** 极简 PostgREST 链 fake：select/insert/update + eq/order/limit + single/maybeSingle/thenable。 */
function fakeSvc(tables: Record<string, Row[]>) {
  let seq = 0;
  const svc = {
    from: (table: string) => {
      let mode: "select" | "insert" | "update" = "select";
      let payload: Row | Row[] | null = null;
      const eqs: Array<[string, unknown]> = [];
      const applyEqs = (rows: Row[]) => eqs.reduce((acc, [c, v]) => acc.filter((r) => r[c] === v), rows);
      const exec = () => {
        if (mode === "insert") {
          const arr = Array.isArray(payload) ? payload : [payload ?? {}];
          const inserted = arr.map((r) => ({ id: `claim-${++seq}`, created_at: new Date().toISOString(), ...r }));
          (tables[table] ??= []).push(...(inserted as Row[]));
          return { data: inserted, error: null };
        }
        if (mode === "update") {
          const matched = applyEqs([...(tables[table] ?? [])]);
          for (const row of matched) Object.assign(row, payload ?? {});
          return { data: matched, error: null };
        }
        return { data: applyEqs([...(tables[table] ?? [])]), error: null };
      };
      const b: Record<string, unknown> = {
        select: () => b,
        insert: (row: Row | Row[]) => { mode = "insert"; payload = row; return b; },
        update: (row: Row) => { mode = "update"; payload = row; return b; },
        eq: (c: string, v: unknown) => { eqs.push([c, v]); return b; },
        order: () => b,
        limit: () => b,
        lte: () => b,
        single: async () => {
          const r = exec();
          const rows = (r.data ?? []) as Row[];
          return { data: rows[0] ?? null, error: rows[0] ? null : { message: "no rows" } };
        },
        maybeSingle: async () => {
          const r = exec();
          const rows = (r.data ?? []) as Row[];
          return { data: rows[0] ?? null, error: null };
        },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
          Promise.resolve(exec()).then(res, rej),
      };
      return b;
    },
  };
  return { svc: svc as never, tables };
}

function settledContract(overrides: Partial<WarrantyContractLike> = {}): WarrantyContractLike {
  return {
    id: "contract-1",
    customer_id: "cust-1",
    provider_id: "prov-1",
    fund_status: "SETTLED",
    settled_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    warranty_expires_at: new Date(Date.now() + 28 * 86_400_000).toISOString(),
    terms: { category: "同城跑腿", warrantyDays: 30 },
    amount: 200,
    ...overrides,
  };
}

describe("批17B 服务层闭环", () => {
  it("发起成功落 pending + 48h 截止；第二次被在途锁拦", async () => {
    const { svc, tables } = fakeSvc({ warranty_claims: [], notifications: [], contract_messages: [] });
    const before = Date.now();
    const r1 = await createWarrantyClaim(svc, {
      contract: settledContract(),
      userId: "cust-1",
      reason: "文件被压坏了需要返修处理",
      photoUrls: ["data:image/png;base64,AAA"],
    });
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.data.status).toBe("pending_response");
      const deadlineMs = Date.parse(r1.data.response_deadline);
      expect(deadlineMs).toBeGreaterThanOrEqual(before + 47 * 3600_000);
      expect(deadlineMs).toBeLessThanOrEqual(Date.now() + 49 * 3600_000);
    }
    const r2 = await createWarrantyClaim(svc, {
      contract: settledContract(),
      userId: "cust-1",
      reason: "还有问题继续返修",
      photoUrls: ["data:image/png;base64,BBB"],
    });
    expect(r2.ok).toBe(false);
    if (!r2.ok) expect(r2.code).toBe("WARRANTY_IN_FLIGHT");
    expect(tables.warranty_claims).toHaveLength(1);
  });

  it("无照片拦截、非需求方拦截、过保拦截", async () => {
    const { svc } = fakeSvc({ warranty_claims: [] });
    const noPhoto = await createWarrantyClaim(svc, {
      contract: settledContract(), userId: "cust-1", reason: "问题很明显需要处理", photoUrls: [],
    });
    expect(!noPhoto.ok && noPhoto.code).toBe("PHOTO_REQUIRED");
    const notCust = await createWarrantyClaim(svc, {
      contract: settledContract(), userId: "prov-1", reason: "问题很明显需要处理", photoUrls: ["data:image/png;base64,AAA"],
    });
    expect(!notCust.ok && notCust.code).toBe("NOT_CUSTOMER");
    const expired = await createWarrantyClaim(svc, {
      contract: settledContract({ warranty_expires_at: new Date(Date.now() - 1000).toISOString() }),
      userId: "cust-1", reason: "问题很明显需要处理", photoUrls: ["data:image/png;base64,AAA"],
    });
    expect(!expired.ok && expired.code).toBe("WARRANTY_EXPIRED");
  });

  it("接受→交验→确认结案全链", async () => {
    const { svc, tables } = fakeSvc({
      warranty_claims: [{
        id: "claim-1", contract_id: "contract-1", customer_id: "cust-1", provider_id: "prov-1",
        reason: "文件被压坏", photo_urls: ["data:image/png;base64,AAA"], status: "pending_response",
        provider_reply: null, provider_evidence_photos: [], completion_photos: [], completion_note: null,
        ai_review: null, admin_decision: null, decided_by: null,
        response_deadline: new Date(Date.now() + 3600_000).toISOString(),
        created_at: new Date().toISOString(), resolved_at: null,
      }],
      notifications: [], contract_messages: [],
    });
    const acc = await respondToClaim(svc, { claimId: "claim-1", userId: "prov-1", action: "accept" });
    expect(acc.ok).toBe(true);
    const proof = await submitClaimProof(svc, { claimId: "claim-1", userId: "prov-1", photos: ["data:image/png;base64,CCC"], note: "已修复" });
    expect(proof.ok).toBe(true);
    const conf = await confirmClaimCompletion(svc, { claimId: "claim-1", userId: "cust-1" });
    expect(conf.ok).toBe(true);
    if (conf.ok) expect(conf.data.status).toBe("completed");
    expect((tables.warranty_claims[0] as Row).status).toBe("completed");
  });

  it("超范围申辩免盲扣（信用不变、AI建议落库），管理员裁定属保内才扣分", async () => {
    const { svc, tables } = fakeSvc({
      warranty_claims: [{
        id: "claim-1", contract_id: "contract-1", customer_id: "cust-1", provider_id: "prov-1",
        reason: "电脑屏幕碎了需要赔", photo_urls: ["data:image/png;base64,AAA"], status: "pending_response",
        provider_reply: null, provider_evidence_photos: [], completion_photos: [], completion_note: null,
        ai_review: null, admin_decision: null, decided_by: null,
        response_deadline: new Date(Date.now() + 3600_000).toISOString(),
        created_at: new Date().toISOString(), resolved_at: null,
      }],
      profiles: [{ id: "prov-1", credit_score: 90, role: "provider" }, { id: "admin-1", credit_score: 100, role: "admin" }],
      credit_events: [], notifications: [], contract_messages: [],
      contracts: [{ id: "contract-1", terms: { category: "同城跑腿" } }],
    });
    const disp = await respondToClaim(svc, {
      claimId: "claim-1", userId: "prov-1", action: "dispute_scope",
      reason: "屏幕新损坏，不属于原合同跑腿范围", evidencePhotos: ["data:image/png;base64,DDD"],
    });
    expect(disp.ok).toBe(true);
    const prov = (tables.profiles as Row[]).find((p) => p.id === "prov-1");
    expect(prov?.credit_score).toBe(90);
    expect((tables.credit_events as Row[]).length).toBe(0);
    if (disp.ok) {
      const review = disp.data.ai_review as { recommendation?: string } | null;
      expect(review?.recommendation).toBeDefined();
    }

    const decided = await decideDisputedClaim(svc, { claimId: "claim-1", adminId: "admin-1", decision: "in_warranty" });
    expect(decided.ok).toBe(true);
    expect(prov?.credit_score).toBe(85);
    expect((tables.credit_events as Row[])[0]?.delta).toBe(-5);
  });

  it("48h 超时未响应转违约并扣3分，重复巡检不重复扣", async () => {
    const claim: WarrantyClaimRow = {
      id: "claim-1", contract_id: "contract-1", customer_id: "cust-1", provider_id: "prov-1",
      reason: "问题需要处理", photo_urls: ["data:image/png;base64,AAA"], status: "pending_response",
      provider_reply: null, provider_evidence_photos: [], completion_photos: [], completion_note: null,
      ai_review: null, admin_decision: null, decided_by: null,
      response_deadline: new Date(Date.now() - 1000).toISOString(),
      created_at: new Date().toISOString(), resolved_at: null,
    };
    const { svc, tables } = fakeSvc({
      warranty_claims: [{ ...claim }],
      profiles: [{ id: "prov-1", credit_score: 90 }],
      credit_events: [], notifications: [], contract_messages: [],
    });
    expect(await expireClaimIfOverdue(svc, claim)).toBe(true);
    const prov = (tables.profiles as Row[])[0];
    expect(prov.credit_score).toBe(87);
    const again = await expireClaimIfOverdue(svc, { ...claim, status: "expired_no_response" });
    expect(again).toBe(false);
    expect(prov.credit_score).toBe(87);
  });
});
