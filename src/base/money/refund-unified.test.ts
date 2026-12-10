import { test } from "node:test";
import assert from "node:assert/strict";
import { calculateUnifiedRefund, demandStatusToServiceStage } from "./refund-unified.ts";
import type { IContractProtocolDef } from "../order/contract-engine.ts";

const DEF = {
  refundRules: [
    { stage: 0, customerGets: "all" as const },
    { stage: 1, customerGets: "all" as const },
    { stage: 1, providerRatio: 1, providerMax: 30, customerGets: "rest" as const, withinHours: 24 },
    { stage: 2, providerRatio: 0.1, providerMax: 30, customerGets: "rest" as const },
    { stage: 5, providerRatio: 0.5, customerGets: "rest" as const },
  ],
} as unknown as IContractProtocolDef;

test("统一退款：开工前近日取消 → 当日档师傅得车马费上限", () => {
  const now = Date.parse("2026-12-11T00:00:00.000Z");
  const r = calculateUnifiedRefund({
    protocolDef: DEF,
    serviceStage: 1,
    amountYuan: 200,
    startsAtMs: now + 5 * 3_600_000,
    nowMs: now,
  });
  assert.deepEqual(r, { provider: 30, customer: 170 });
});

test("统一退款：提前取消 → 全退客户（无时限档）", () => {
  const now = Date.parse("2026-12-11T00:00:00.000Z");
  const r = calculateUnifiedRefund({
    protocolDef: DEF,
    serviceStage: 1,
    amountYuan: 200,
    startsAtMs: now + 72 * 3_600_000,
    nowMs: now,
  });
  assert.deepEqual(r, { provider: 0, customer: 200 });
});

test("统一退款：无 startsAt 时当日档不命中", () => {
  const r = calculateUnifiedRefund({ protocolDef: DEF, serviceStage: 1, amountYuan: 200 });
  assert.deepEqual(r, { provider: 0, customer: 200 });
});

test("demandStatusToServiceStage 映射", () => {
  assert.equal(demandStatusToServiceStage("ASSIGNED"), 1);
  assert.equal(demandStatusToServiceStage("DEPARTED"), 2);
  assert.equal(demandStatusToServiceStage("ARRIVED"), 3);
  assert.equal(demandStatusToServiceStage("STARTED"), 4);
  assert.equal(demandStatusToServiceStage("OPEN"), 0);
});
