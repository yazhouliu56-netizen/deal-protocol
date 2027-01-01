import { describe, expect, it, vi } from "vitest";

vi.mock("@/adapters/ai/gateway/engine", () => ({
  completeText: async () => {
    throw new Error("gateway down");
  },
}));

const visionState = vi.hoisted(() => ({
  impl: null as null | ((args: Record<string, unknown>) => Promise<unknown>),
}));
vi.mock("@/lib/ai/vision-router", () => ({
  callVisionModel: (args: Record<string, unknown>) =>
    visionState.impl ? visionState.impl(args) : Promise.resolve(null),
}));

import {
  AddendumError,
  cleanPhotoList,
  confirmAddendumPaid,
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

function makeSvc(seed: Record<string, Row[]>, opts?: { rpcMissing?: boolean }) {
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
  // 原子确认 RPC 内存模拟（锁行语义：同步查改、幂等判重、库内值递增）；rpcMissing 时整键缺席走 fail-closed 路径。
  (svc as { rpc?: unknown }).rpc = opts?.rpcMissing
    ? undefined
    : async (fn: string, args: Record<string, unknown>) => {
        if (fn !== "confirm_addendum_paid_once") {
          return { data: null, error: { code: "PGRST202", message: `${fn} not found` } };
        }
        const add = (stores.contract_addendums ?? []).find((r) => r.id === args.p_addendum_id);
        if (!add) {
          return { data: { confirmed: false, already_confirmed: false, reason: "addendum_not_found", contract_id: null, total_cents: 0, new_contract_amount_cents: 0 }, error: null };
        }
        const contract = (stores.contracts ?? []).find((r) => r.id === add.contract_id);
        const totalCents = Math.round(Number(add.total_extra_yuan ?? 0) * 100);
        if (add.status === "accepted_paid") {
          return { data: { confirmed: true, already_confirmed: true, reason: "already_confirmed", contract_id: add.contract_id, total_cents: totalCents, new_contract_amount_cents: Math.round(Number(contract?.amount ?? 0) * 100) }, error: null };
        }
        if (add.status !== "accepted_unpaid") {
          return { data: { confirmed: false, already_confirmed: false, reason: "unexpected_status", contract_id: add.contract_id, total_cents: totalCents, new_contract_amount_cents: 0 }, error: null };
        }
        if (args.p_paid_cents != null && Number(args.p_paid_cents) !== totalCents) {
          return { data: { confirmed: false, already_confirmed: false, reason: "amount_mismatch", contract_id: add.contract_id, total_cents: totalCents, new_contract_amount_cents: 0 }, error: null };
        }
        let payment = args.p_payment_id
          ? (stores.payments ?? []).find((p) => p.id === args.p_payment_id)
          : (stores.payments ?? []).find((p) => p.provider_payment_id === args.p_provider_payment_id);
        if (args.p_payment_id && !payment) {
          return { data: { confirmed: false, already_confirmed: false, reason: "payment_not_found", contract_id: add.contract_id, total_cents: totalCents, new_contract_amount_cents: 0 }, error: null };
        }
        if (payment && Math.round(Number(payment.amount ?? 0) * 100) !== totalCents) {
          return { data: { confirmed: false, already_confirmed: false, reason: "payment_amount_mismatch", contract_id: add.contract_id, total_cents: totalCents, new_contract_amount_cents: 0 }, error: null };
        }
        if (!payment) {
          payment = {
            id: `pay-add-${String(add.id)}`,
            contract_id: add.contract_id,
            channel: (args.p_channel as string) ?? "mock",
            provider: (args.p_channel as string) ?? "mock",
            amount: add.total_extra_yuan,
            status: "PENDING",
            provider_payment_id: args.p_provider_payment_id ?? null,
          };
          (stores.payments ??= []).push(payment);
        }
        payment.status = "SUCCEEDED";
        payment.addendum_id = add.id;
        if (args.p_provider_payment_id) payment.provider_payment_id = args.p_provider_payment_id;
        if (args.p_channel) { payment.channel = args.p_channel; payment.provider = args.p_channel; }
        const msRows = (stores.milestone_schedules ?? []).filter((r) => r.contract_id === add.contract_id)
          .sort((x, y) => Number(y.step_number ?? 0) - Number(x.step_number ?? 0));
        if (msRows[0]) msRows[0].amount = Math.round((Number(msRows[0].amount ?? 0) + Number(add.total_extra_yuan ?? 0)) * 100) / 100;
        if (contract) contract.amount = Math.round((Number(contract.amount ?? 0) + Number(add.total_extra_yuan ?? 0)) * 100) / 100;
        add.status = "accepted_paid";
        add.resolved_at = new Date().toISOString();
        return { data: { confirmed: true, already_confirmed: false, reason: "ok", contract_id: add.contract_id, total_cents: totalCents, new_contract_amount_cents: Math.round(Number(contract?.amount ?? 0) * 100) }, error: null };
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
    visionState.impl = null;
    const hot = await priceCheckReceipts({ extraLaborYuan: 10, extraMaterialYuan: 1000, receiptCount: 2 });
    expect(hot.verdict).toBe("review");
    const none = await priceCheckReceipts({ extraLaborYuan: 10, extraMaterialYuan: 1000, receiptCount: 0 });
    expect(none.verdict).toBe("unavailable");
  });

  it("4B 有图走视觉：金额品类一致 → reasonable 且 visionChecked", async () => {
    let seenArgs: Record<string, unknown> | null = null;
    visionState.impl = async (args) => {
      seenArgs = args;
      return {
        content: JSON.stringify({
          clear: true, recognizedAmountYuan: 120, categoryMatch: true,
          note: "小票清晰 联系电话13812345678 金额一致",
        }),
        model: "qwen-vl-max",
        provider: "qwen_vl",
      };
    };
    const r = await priceCheckReceipts({
      extraLaborYuan: 80, extraMaterialYuan: 120, receiptCount: 1,
      category: "压缩机", receiptPhotos: ["data:image/png;base64,RCPT"],
    });
    expect(r.verdict).toBe("reasonable");
    expect(r.visionChecked).toBe(true);
    expect(r.recognizedAmountYuan).toBe(120);
    expect(r.note).not.toContain("13812345678");
    expect((seenArgs as unknown as { timeoutMs?: number }).timeoutMs).toBe(4000);
    visionState.impl = null;
  });

  it("4B 有图视觉识别金额不符 → review（真看图本地比对）", async () => {
    visionState.impl = async () => ({
      content: JSON.stringify({
        clear: true, recognizedAmountYuan: 999, categoryMatch: true, note: "金额对不上",
      }),
      model: "qwen-vl-max",
      provider: "qwen_vl",
    });
    const r = await priceCheckReceipts({
      extraLaborYuan: 80, extraMaterialYuan: 120, receiptCount: 1,
      category: "压缩机", receiptPhotos: ["data:image/png;base64,RCPT"],
    });
    expect(r.verdict).toBe("review");
    expect(r.visionChecked).toBe(true);
    expect(r.recognizedAmountYuan).toBe(999);
    visionState.impl = null;
  });

  it("4B 有图但视觉通道不可用 → 回落启发且 note 如实标注未走视觉核图", async () => {
    visionState.impl = null;
    const r = await priceCheckReceipts({
      extraLaborYuan: 10, extraMaterialYuan: 1000, receiptCount: 1,
      receiptPhotos: ["data:image/png;base64,RCPT"],
    });
    expect(r.verdict).toBe("review");
    expect(r.visionChecked).toBe(false);
    expect(r.note).toContain("未走视觉核图");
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

  it("同意增项两步第一步：只翻 accepted_unpaid，合同额不变、无新流水", async () => {
    const { svc, stores } = makeSvc(baseStores());
    const created = await createAddendum(svc, "ct1", "prov1", {
      extraLaborYuan: 80,
      extraMaterialYuan: 120,
      reason: "压缩机损坏",
      damagePhotos: [IMG],
    });
    const res = await respondAddendum(svc, "ct1", created.addendumId, "cust1", "accept");
    expect(res).toMatchObject({ status: "accepted_unpaid", totalExtraYuan: 200 });
    expect(res.newContractAmountYuan).toBeUndefined();
    expect(stores.contracts[0].amount).toBe(200);
    expect(stores.milestone_schedules[0].amount).toBe(200);
    expect(stores.payments).toHaveLength(1);
    expect(stores.contract_addendums[0].status).toBe("accepted_unpaid");
  });

  it("统一确认：原子增额400+末期400+流水带addendum_id，重复确认不重加", async () => {
    const { svc, stores } = makeSvc(baseStores());
    const created = await createAddendum(svc, "ct1", "prov1", {
      extraLaborYuan: 80,
      extraMaterialYuan: 120,
      reason: "压缩机损坏",
      damagePhotos: [IMG],
    });
    await respondAddendum(svc, "ct1", created.addendumId, "cust1", "accept");
    stores.payments.push({
      id: "pay-add-1", contract_id: "ct1", channel: "mock", provider: "mock",
      amount: 200, status: "PENDING", provider_payment_id: "mock_addendum_1", addendum_id: created.addendumId,
    });
    const conf = await confirmAddendumPaid(svc, {
      addendumId: created.addendumId, paymentId: "pay-add-1", channel: "mock",
      providerPaymentId: "mock_addendum_1", paidAmountYuan: 200,
    });
    expect(conf).toMatchObject({ confirmed: true, alreadyConfirmed: false, newContractAmountYuan: 400 });
    expect(stores.contracts[0].amount).toBe(400);
    expect(stores.milestone_schedules[0].amount).toBe(400);
    const paid = stores.payments.find((p) => p.id === "pay-add-1");
    expect(paid?.status).toBe("SUCCEEDED");
    expect(paid?.addendum_id).toBe(created.addendumId);
    expect(String(stores.contracts[0].contract_doc_markdown ?? "")).toContain("400");
    expect(stores.contract_addendums[0].status).toBe("accepted_paid");

    const replay = await confirmAddendumPaid(svc, {
      addendumId: created.addendumId, paymentId: "pay-add-1", channel: "mock",
      providerPaymentId: "mock_addendum_1", paidAmountYuan: 200,
    });
    expect(replay.alreadyConfirmed).toBe(true);
    expect(stores.contracts[0].amount).toBe(400);
    expect(stores.milestone_schedules[0].amount).toBe(400);
  });

  it("双增项并发确认全部原子累加不丢更新（200+50 → 450）", async () => {
    const { svc, stores } = makeSvc(baseStores());
    const a = await createAddendum(svc, "ct1", "prov1", { extraLaborYuan: 80, extraMaterialYuan: 120, reason: "增项甲", damagePhotos: [IMG] });
    const b = await createAddendum(svc, "ct1", "prov1", { extraLaborYuan: 50, extraMaterialYuan: 0, reason: "增项乙", damagePhotos: [IMG] });
    await respondAddendum(svc, "ct1", a.addendumId, "cust1", "accept");
    await respondAddendum(svc, "ct1", b.addendumId, "cust1", "accept");
    stores.payments.push(
      { id: "pay-a", contract_id: "ct1", channel: "mock", provider: "mock", amount: 200, status: "PENDING", provider_payment_id: "mock_a", addendum_id: a.addendumId },
      { id: "pay-b", contract_id: "ct1", channel: "mock", provider: "mock", amount: 50, status: "PENDING", provider_payment_id: "mock_b", addendum_id: b.addendumId },
    );
    const [ra, rb] = await Promise.all([
      confirmAddendumPaid(svc, { addendumId: a.addendumId, paymentId: "pay-a", channel: "mock", providerPaymentId: "mock_a", paidAmountYuan: 200 }),
      confirmAddendumPaid(svc, { addendumId: b.addendumId, paymentId: "pay-b", channel: "mock", providerPaymentId: "mock_b", paidAmountYuan: 50 }),
    ]);
    expect(ra.confirmed && rb.confirmed).toBe(true);
    expect(stores.contracts[0].amount).toBe(450);
    expect(stores.milestone_schedules[0].amount).toBe(450);
    expect(stores.contract_addendums.every((r) => r.status === "accepted_paid")).toBe(true);
  });

  it("RPC 缺席 fail-closed：抛 ADDENDUM_RPC_MISSING 且不增额不翻状态", async () => {
    const { svc, stores } = makeSvc(baseStores(), { rpcMissing: true });
    const created = await createAddendum(svc, "ct1", "prov1", {
      extraLaborYuan: 80, extraMaterialYuan: 120, reason: "压缩机损坏", damagePhotos: [IMG],
    });
    await respondAddendum(svc, "ct1", created.addendumId, "cust1", "accept");
    stores.payments.push({
      id: "pay-add-1", contract_id: "ct1", channel: "mock", provider: "mock",
      amount: 200, status: "PENDING", provider_payment_id: "mock_addendum_1", addendum_id: created.addendumId,
    });
    await expect(
      confirmAddendumPaid(svc, { addendumId: created.addendumId, paymentId: "pay-add-1", channel: "mock", providerPaymentId: "mock_addendum_1", paidAmountYuan: 200 }),
    ).rejects.toMatchObject({ code: "ADDENDUM_RPC_MISSING" });
    expect(stores.contracts[0].amount).toBe(200);
    expect(stores.contract_addendums[0].status).toBe("accepted_unpaid");
    expect(stores.payments.find((p) => p.id === "pay-add-1")?.status).toBe("PENDING");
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

describe("第4A刀 增项比例风控 + 家庭代付响应", () => {
  function familyStores() {
    const seed = baseStores();
    seed.contracts[0] = { ...seed.contracts[0], account_group_id: "fam1" };
    seed.group_members = [
      { group_id: "fam1", user_id: "cust1", member_role: "elder_member" },
      { group_id: "fam1", user_id: "payer1", member_role: "payer_admin" },
      { group_id: "fam1", user_id: "owner1", member_role: "payer_admin" },
    ];
    seed.account_groups = [{ id: "fam1", owner_user_id: "owner1" }];
    return seed;
  }

  it("比例 ≤50% 放行且不标 highRatio；>50% 放行但 highRatio 预警落 ai_price_check", async () => {
    const { svc, stores } = makeSvc(baseStores());
    const low = await createAddendum(svc, "ct1", "prov1", {
      extraLaborYuan: 80, extraMaterialYuan: 0, reason: "加装支架", damagePhotos: [IMG],
    });
    expect(low.highRatio).toBe(false);
    const lowRow = stores.contract_addendums.find((r) => r.id === low.addendumId);
    expect((lowRow?.ai_price_check as Record<string, unknown>).highRatio).toBeUndefined();

    const high = await createAddendum(svc, "ct1", "prov1", {
      extraLaborYuan: 80, extraMaterialYuan: 120, reason: "压缩机损坏需更换", damagePhotos: [IMG],
    });
    // 累计 (80+200)/200=140% → 放行但预警
    expect(high.highRatio).toBe(true);
    const highRow = stores.contract_addendums.find((r) => r.id === high.addendumId);
    const check = highRow?.ai_price_check as Record<string, unknown>;
    expect(check.highRatio).toBe(true);
    expect(Number(check.addendumRatio)).toBeGreaterThan(0.5);
  });

  it("累计恰 200% 放行、超 200% 硬拦截 ADDENDUM_RATIO_EXCEEDED 400 不落库", async () => {
    const { svc, stores } = makeSvc(baseStores());
    await createAddendum(svc, "ct1", "prov1", {
      extraLaborYuan: 200, extraMaterialYuan: 0, reason: "整机更换", damagePhotos: [IMG],
    });
    await createAddendum(svc, "ct1", "prov1", {
      extraLaborYuan: 200, extraMaterialYuan: 0, reason: "整机更换二期", damagePhotos: [IMG],
    });
    // 累计 400/200=200% 整放行；再加 ¥1 → 200.5% 硬拦截
    await expect(
      createAddendum(svc, "ct1", "prov1", {
        extraLaborYuan: 1, extraMaterialYuan: 0, reason: "零星补件", damagePhotos: [IMG],
      }),
    ).rejects.toMatchObject({ code: "ADDENDUM_RATIO_EXCEEDED", status: 400 });
    expect(stores.contract_addendums).toHaveLength(2);
  });

  it("payer_admin 可 accept/reject 本家庭增项，无关第三方 403，创建时通知代付人", async () => {
    const { svc, stores } = makeSvc(familyStores());
    const created = await createAddendum(svc, "ct1", "prov1", {
      extraLaborYuan: 50, extraMaterialYuan: 0, reason: "更换阀门", damagePhotos: [IMG],
    });
    const payerNotifs = stores.notifications.filter((n) => n.user_id === "payer1");
    expect(payerNotifs.some((n) => String(n.title).includes("待确认"))).toBe(true);

    const accepted = await respondAddendum(svc, "ct1", created.addendumId, "payer1", "accept");
    expect(accepted.status).toBe("accepted_unpaid");

    const second = await createAddendum(svc, "ct1", "prov1", {
      extraLaborYuan: 40, extraMaterialYuan: 0, reason: "加装支架", damagePhotos: [IMG],
    });
    const rejected = await respondAddendum(svc, "ct1", second.addendumId, "owner1", "reject");
    expect(rejected.status).toBe("rejected");

    const third = await createAddendum(svc, "ct1", "prov1", {
      extraLaborYuan: 30, extraMaterialYuan: 0, reason: "补漏", damagePhotos: [IMG],
    });
    await expect(respondAddendum(svc, "ct1", third.addendumId, "stranger1", "accept"))
      .rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
  });
});
