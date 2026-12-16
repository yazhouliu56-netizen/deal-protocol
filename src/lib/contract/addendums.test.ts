import { describe, expect, it, vi } from "vitest";

vi.mock("@/adapters/ai/gateway/engine", () => ({
  completeText: async () => {
    throw new Error("gateway down");
  },
}));

import {
  AddendumError,
  cleanPhotoList,
  createAddendum,
  normalizeMaterialMode,
  priceCheckReceipts,
  respondAddendum,
  validateAddendumAmounts,
} from "./addendums";
import { buildContractMarkdownFromTerms } from "@/lib/contract-builder";
import { draftToDemandBody } from "@/lib/demand/draft-to-demand";
import { emptyDraft } from "@/base/order/publish-draft";

type Row = Record<string, unknown>;

function makeSvc(seed: Record<string, Row[]>) {
  const stores: Record<string, Row[]> = {};
  for (const [k, v] of Object.entries(seed)) stores[k] = v.map((r) => ({ ...r }));
  let seq = 100;
  const svc = {
    from: (table: string) => {
      let mode: "select" | "insert" | "update" = "select";
      let payload: Row | Row[] | null = null;
      let updatePatch: Row | null = null;
      const eqs: Array<[string, unknown]> = [];
      let orderCol: string | null = null;
      let orderAsc = true;
      let limitN: number | null = null;
      const applyFilters = (rows: Row[]) => {
        let out = rows;
        for (const [c, v] of eqs) out = out.filter((r) => r[c] === v);
        if (orderCol) {
          out = [...out].sort((x, y) => {
            const xv = String(x[orderCol!] ?? "");
            const yv = String(y[orderCol!] ?? "");
            return orderAsc ? xv.localeCompare(yv) : yv.localeCompare(xv);
          });
        }
        if (limitN != null) out = out.slice(0, limitN);
        return out;
      };
      const b: Record<string, unknown> = {
        select: () => b,
        insert: (row: Row | Row[]) => {
          mode = "insert";
          payload = row;
          return b;
        },
        update: (patch: Row) => {
          mode = "update";
          updatePatch = patch;
          return b;
        },
        eq: (c: string, v: unknown) => {
          eqs.push([c, v]);
          return b;
        },
        order: (c: string, o?: { ascending?: boolean }) => {
          orderCol = c;
          orderAsc = o?.ascending !== false;
          return b;
        },
        limit: (n: number) => {
          limitN = n;
          return b;
        },
        single: async () => {
          const arr = Array.isArray(payload) ? payload : [payload ?? {}];
          const inserted = arr.map((r) => ({ id: `id-${++seq}`, ...r }));
          (stores[table] ??= []).push(...inserted);
          return { data: inserted[0], error: null };
        },
        maybeSingle: async () => {
          const rows = applyFilters([...(stores[table] ?? [])]);
          return { data: rows[0] ?? null, error: null };
        },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
          if (mode === "insert") {
            const arr = Array.isArray(payload) ? payload : [payload ?? {}];
            const inserted = arr.map((r) => ({ id: `id-${++seq}`, ...r }));
            (stores[table] ??= []).push(...inserted);
            return Promise.resolve({ data: inserted, error: null }).then(res, rej);
          }
          if (mode === "update") {
            const matched = applyFilters([...(stores[table] ?? [])]);
            // 回填 patch 到原行（applyFilters 返回的是拷贝引用同一对象，filter 不复制行对象）
            for (const row of matched) Object.assign(row, updatePatch ?? {});
            return Promise.resolve({ data: matched, error: null }).then(res, rej);
          }
          return Promise.resolve({ data: applyFilters([...(stores[table] ?? [])]), error: null }).then(res, rej);
        },
      };
      return b;
    },
  };
  return { svc: svc as never, stores };
}

function baseStores() {
  return {
    contracts: [
      {
        id: "ct1",
        customer_id: "cust1",
        provider_id: "prov1",
        amount: 200,
        fund_status: "HELD",
        terms: JSON.stringify({
          title: "空调维修",
          category: "家电维修",
          amountYuan: 200,
          materialMode: "inspect_first",
          inspectionFeeYuan: 50,
          stages: [{ title: "整单交付", weightPct: 100, acceptance: "完工", amountYuan: 200 }],
          refundRules: [],
          evidence: [],
          commission: { platform: 0.11, satisfactionHold: 0 },
          deliveryStandards: [],
          customNotes: null,
          arbitrationAgreement: true,
          generatedBy: "structured-fallback",
          ammoId: "appliance-repair-v1",
          protocolDefId: "protocol_appliance",
          bizParams: { materialMode: "inspect_first" },
        }),
      },
    ],
    milestone_schedules: [{ id: "ms1", contract_id: "ct1", step_number: 1, amount: 200, status: "PENDING" }],
    payments: [
      { id: "pay1", contract_id: "ct1", channel: "mock", provider: "mock", amount: 200, status: "SUCCEEDED", provider_payment_id: "mock_1", created_at: "2026-12-16T00:00:00.000Z" },
    ],
    provider_wallets: [{ provider_id: "prov1", balance: 100 }],
    wallet_logs: [] as Row[],
    notifications: [] as Row[],
    split_records: [] as Row[],
    contract_addendums: [] as Row[],
    contract_messages: [] as Row[],
  } as Record<string, Row[]>;
}

const IMG = "data:image/png;base64,AAA";

describe("批19B 材料模式快照纯口径", () => {
  it("normalizeMaterialMode 只认三模式", () => {
    expect(normalizeMaterialMode("labor_only")).toBe("labor_only");
    expect(normalizeMaterialMode("all_inclusive")).toBe("all_inclusive");
    expect(normalizeMaterialMode("inspect_first")).toBe("inspect_first");
    expect(normalizeMaterialMode("whatever")).toBeNull();
  });

  it("合同全文含检测费抵扣/仅结检测费条款", () => {
    const stores = baseStores();
    const terms = JSON.parse(String(stores.contracts[0].terms)) as never;
    const md = buildContractMarkdownFromTerms(terms, null);
    expect(md).toContain("先上门检测定损");
    expect(md).toContain("检测费直接抵扣");
    expect(md).toContain("仅结清该检测费");
    expect(md).toContain("¥50");
  });

  it("纯人工模式全文含空跑检测费约定", () => {
    const md = buildContractMarkdownFromTerms(
      {
        title: "安装油烟机",
        category: "家电维修",
        amountYuan: 150,
        startsAt: null,
        bizParams: { materialMode: "labor_only" },
        stages: [],
        refundRules: [],
        evidence: [],
        commission: { platform: 0.11, satisfactionHold: 0 },
        deliveryStandards: [],
        customNotes: null,
        arbitrationAgreement: true,
        generatedBy: "structured-fallback",
        ammoId: null,
        protocolDefId: "x",
        materialMode: "labor_only",
        inspectionFeeYuan: 30,
      } as never,
      null,
    );
    expect(md).toContain("纯人工");
    expect(md).toContain("无法完成安装");
  });

  it("草案映射落 bizParams.materialMode/inspectionFeeYuan", () => {
    const body = draftToDemandBody(
      { ...emptyDraft(), category: "家电维修" },
      { extras: { materialMode: "inspect_first", inspectionFeeYuan: 50 } },
    ) as { bizParams?: Record<string, unknown> };
    expect(body.bizParams?.materialMode).toBe("inspect_first");
    expect(body.bizParams?.inspectionFeeYuan).toBe(50);
  });
});

describe("批19B 增项金额与照片校验", () => {
  it("金额合计>0 且均非负；照片只收图形态并限量", () => {
    expect(validateAddendumAmounts(80, 120)).toEqual({ labor: 80, material: 120, total: 200 });
    expect(() => validateAddendumAmounts(0, 0)).toThrow(AddendumError);
    expect(() => validateAddendumAmounts(-1, 10)).toThrow(AddendumError);
    expect(cleanPhotoList([IMG, "javascript:alert(1)", 42], 4)).toEqual([IMG]);
  });

  it("小票 AI 不可用时回落结构化提示（畸高 → review）", async () => {
    const hot = await priceCheckReceipts({ extraLaborYuan: 10, extraMaterialYuan: 1000, receiptCount: 2 });
    expect(hot.verdict).toBe("review");
    const none = await priceCheckReceipts({ extraLaborYuan: 10, extraMaterialYuan: 1000, receiptCount: 0 });
    expect(none.verdict).toBe("unavailable");
  });
});

describe("批19B 增项服务三路处置", () => {
  it("无故障照发起被拦；有照片正常落 pending", async () => {
    const { svc, stores } = makeSvc(baseStores());
    await expect(
      createAddendum(svc, "ct1", "prov1", { extraLaborYuan: 80, extraMaterialYuan: 120, reason: "压缩机损坏需更换", damagePhotos: [] }),
    ).rejects.toMatchObject({ code: "DAMAGE_PHOTO_REQUIRED" });
    const ok = await createAddendum(svc, "ct1", "prov1", {
      extraLaborYuan: 80,
      extraMaterialYuan: 120,
      reason: "压缩机损坏需更换，外出采购按实票、路程补贴封顶 ¥30",
      damagePhotos: [IMG],
      receiptPhotos: [IMG],
    });
    expect(ok.totalExtraYuan).toBe(200);
    expect(stores.contract_addendums).toHaveLength(1);
    expect(stores.contract_addendums[0].status).toBe("pending");
    expect(stores.contract_addendums[0].inspection_fee_yuan).toBe(50);
  });

  it("同意增项：补托管增额（合同额/末期/新流水）", async () => {
    const { svc, stores } = makeSvc(baseStores());
    const created = await createAddendum(svc, "ct1", "prov1", {
      extraLaborYuan: 80,
      extraMaterialYuan: 120,
      reason: "压缩机损坏",
      damagePhotos: [IMG],
    });
    const res = await respondAddendum(svc, "ct1", created.addendumId, "cust1", "accept");
    expect(res).toMatchObject({ status: "accepted_paid", newContractAmountYuan: 400 });
    expect(stores.contracts[0].amount).toBe(400);
    expect(stores.milestone_schedules[0].amount).toBe(400);
    const extraPay = stores.payments.find((p) => p.amount === 200 && p.status === "SUCCEEDED" && p.id !== "pay1");
    expect(extraPay).toBeTruthy();
    expect(String(stores.contracts[0].contract_doc_markdown ?? "")).toContain("400");
  });

  it("不修仅结检测费：放款 ¥50 入钱包 + 余款 ¥150 经退款通道退回 + 结案", async () => {
    const { svc, stores } = makeSvc(baseStores());
    const created = await createAddendum(svc, "ct1", "prov1", {
      extraLaborYuan: 60,
      extraMaterialYuan: 0,
      reason: "主板损坏",
      damagePhotos: [IMG],
    });
    const refundCalls: number[] = [];
    const res = await respondAddendum(svc, "ct1", created.addendumId, "cust1", "decline_inspection", {
      refundFn: async (amountYuan: number) => {
        refundCalls.push(amountYuan);
        return { ok: true, refundRef: "mock_refund_x" };
      },
    });
    expect(res).toMatchObject({ status: "declined_inspection_settled", inspectionFeeYuan: 50, refundYuan: 150 });
    expect(refundCalls).toEqual([150]);
    expect(stores.provider_wallets[0].balance).toBe(150);
    expect(stores.wallet_logs.some((l) => l.type === "inspection_fee" && l.amount === 50)).toBe(true);
    expect(stores.contracts[0].fund_status).toBe("SETTLED");
  });

  it("拒绝增项仅标记不走钱", async () => {
    const { svc, stores } = makeSvc(baseStores());
    const created = await createAddendum(svc, "ct1", "prov1", {
      extraLaborYuan: 10,
      extraMaterialYuan: 10,
      reason: "加装支架",
      damagePhotos: [IMG],
    });
    const res = await respondAddendum(svc, "ct1", created.addendumId, "cust1", "reject");
    expect(res.status).toBe("rejected");
    expect(stores.contracts[0].amount).toBe(200);
    expect(stores.contracts[0].fund_status).toBe("HELD");
  });
});
