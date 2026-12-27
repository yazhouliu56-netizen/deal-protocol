/** 批20 四维低佣考卷：场景基础率/边际阶梯/封顶/材料0抽佣/复约平滑/直签通道/保底钳制/三本账/策略钳制。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyCommissionFloor,
  computeCommission,
  inferValueTypeFromCategory,
  isHighRiskForCommission,
  normalizeCommissionPolicy,
  splitCommissionLedgers,
} from "./commission.ts";

test("场景基础费率：功能上门 ¥300 = 9% → ¥27；情绪照护 ¥300 = 10% → ¥30", () => {
  const f = computeCommission(300, { category: "日常保洁", valueType: "functional" });
  assert.equal(f.commissionYuan, 27);
  assert.equal(f.scene, "functional");
  assert.equal(f.capped, false);
  assert.equal(inferValueTypeFromCategory("上门按摩"), "experiential");
  const e = computeCommission(300, { category: "上门按摩" });
  assert.equal(e.valueType, "experiential");
  assert.equal(e.scene, "complex");
  assert.equal(e.commissionYuan, 30);
});

test("纯线上低风险 8%：显式 scene=online ¥300 → ¥24；线上类目同口径", () => {
  assert.equal(computeCommission(300, { valueType: "functional", scene: "online" }).commissionYuan, 24);
  const r = computeCommission(300, { category: "线上保洁咨询", valueType: "functional" });
  assert.equal(r.scene, "online");
  assert.equal(r.commissionYuan, 24);
});

test("搭子 0 佣金：scene=buddy 与 isZeroCommissionBuddy 均恒 0", () => {
  assert.equal(computeCommission(1000, { scene: "buddy" }).commissionYuan, 0);
  assert.equal(computeCommission(1000, { isZeroCommissionBuddy: true }).scene, "buddy");
  assert.equal(computeCommission(1000, { isZeroCommissionBuddy: true }).commissionYuan, 0);
});

test("高敏 R3：第一段按 10% 高保障率、第二段边际 7%：功能型 R3 ¥1000 = 500×10% + 500×7% = ¥85", () => {
  assert.equal(isHighRiskForCommission("R3", "维修"), true);
  assert.equal(isHighRiskForCommission(null, "高压电工"), true);
  const r = computeCommission(1000, { valueType: "functional", riskTier: "R3" });
  assert.equal(r.commissionYuan, 85);
  assert.equal(r.appliedRate, 0.1);
  assert.equal(r.riskUplift, 0.01);
});

test("金额边际阶梯：功能型 ¥3000 = 500×9% + 1500×6.5% + 1000×3.5% = ¥177.5；情绪型 ¥3000 = ¥182.5", () => {
  const f = computeCommission(3000, { valueType: "functional" });
  assert.equal(f.commissionYuan, 177.5);
  assert.equal(f.overThresholdYuan, 1000);
  assert.equal(f.capped, false);
  assert.equal(computeCommission(3000, { valueType: "experiential" }).commissionYuan, 182.5);
});

test("封顶：常规 ¥450（¥15000 名义 ¥597.5 → ¥450）；大工程 ≥¥20,000 封顶 ¥3,000（¥100000 名义 ¥3542.5 → ¥3000）", () => {
  const mid = computeCommission(15000, { valueType: "functional" });
  assert.equal(mid.commissionYuan, 450);
  assert.equal(mid.capped, true);
  const big = computeCommission(100000, { valueType: "functional" });
  assert.equal(big.commissionYuan, 3000);
  assert.equal(big.capped, true);
});

test("材料实票 0 抽佣：¥1000 含材料 ¥200 → 按 ¥800 计佣 = 500×9% + 300×6.5% = ¥64.5", () => {
  const r = computeCommission(1000, { valueType: "functional", extraMaterialYuan: 200 });
  assert.equal(r.commissionableYuan, 800);
  assert.equal(r.materialExcludedYuan, 200);
  assert.equal(r.commissionYuan, 64.5);
  assert.equal(computeCommission(500, { valueType: "functional", extraMaterialYuan: 9999 }).commissionYuan, 0);
});

test("模板覆盖率替换第一段费率（边际阶梯与封顶仍生效）：override 8% 功能型 R3 ¥1000 = 500×8% + 500×7% = ¥75", () => {
  const r = computeCommission(1000, { valueType: "functional", overrideRate: 0.08, riskTier: "high" });
  assert.equal(r.baseRate, 0.08);
  assert.equal(r.commissionYuan, 75);
});

test("熟客平滑：第 2–3 单封顶 7.5%（¥300 → ¥22.5）；第 4+ 单向 5%（¥300 → ¥15）；R3 第 4+ 单 7%（¥300 → ¥21）；高纠纷户不降", () => {
  assert.equal(computeCommission(300, { valueType: "functional", repeatCount: 2 }).commissionYuan, 22.5);
  assert.equal(computeCommission(300, { valueType: "functional", repeatCount: 3 }).repeatCapped, true);
  assert.equal(computeCommission(300, { valueType: "functional", repeatCount: 4 }).commissionYuan, 15);
  assert.equal(computeCommission(300, { valueType: "functional", riskTier: "R3", repeatCount: 4 }).commissionYuan, 21);
  const risky = computeCommission(300, { valueType: "functional", repeatCount: 9, highDisputeRisk: true });
  assert.equal(risky.commissionYuan, 27);
  assert.equal(risky.repeatCapped, false);
});

test("自带直签通道：固定 4%（¥1000 → ¥40）、封顶 ¥200（¥10000 名义 ¥400 → ¥200）、材料仍 0 抽佣", () => {
  const d = computeCommission(1000, { isDirectContract: true });
  assert.equal(d.commissionYuan, 40);
  assert.equal(d.directContract, true);
  assert.equal(d.appliedRate, 0.04);
  const capped = computeCommission(10000, { isDirectContract: true, valueType: "experiential", repeatCount: 9 });
  assert.equal(capped.commissionYuan, 200);
  assert.equal(capped.capped, true);
  assert.equal(computeCommission(1200, { isDirectContract: true, extraMaterialYuan: 200 }).commissionYuan, 40);
});

test("保底钳制：佣金 ¥60（基数 ¥1000）减免 ¥27 会击穿 5% 保底 ¥50 → 实际减免 ¥10、实收 ¥50；R3 保底 7%", () => {
  const normal = applyCommissionFloor({ amountYuan: 1000, commissionYuan: 60, discountYuan: 27 });
  assert.equal(normal.floorYuan, 50);
  assert.equal(normal.appliedDiscountYuan, 10);
  assert.equal(normal.payableCommissionYuan, 50);
  assert.equal(normal.floored, true);
  const r3 = applyCommissionFloor({ amountYuan: 1000, commissionYuan: 80, discountYuan: 30, isHighRisk: true });
  assert.equal(r3.floorYuan, 70);
  assert.equal(r3.appliedDiscountYuan, 10);
  assert.equal(r3.payableCommissionYuan, 70);
  const safe = applyCommissionFloor({ amountYuan: 1000, commissionYuan: 90, discountYuan: 27 });
  assert.equal(safe.floored, false);
  assert.equal(safe.payableCommissionYuan, 63);
});

test("保底豁免：搭子单与直签通道不设 5%/7% 保底线", () => {
  const buddy = applyCommissionFloor({ amountYuan: 1000, commissionYuan: 0, discountYuan: 0, isZeroCommissionBuddy: true });
  assert.equal(buddy.floorRate, 0);
  assert.equal(buddy.floored, false);
  const direct = applyCommissionFloor({ amountYuan: 1000, commissionYuan: 40, discountYuan: 5, isDirectContract: true });
  assert.equal(direct.floorRate, 0);
  assert.equal(direct.appliedDiscountYuan, 5);
});

test("内部三本账：¥100 → 50/25/25；直签 ¥40 → 100% 归底座；零佣金三账恒 0；尾差守恒", () => {
  const s = splitCommissionLedgers(100);
  assert.deepEqual([s.baseYuan, s.supplyYuan, s.demandYuan], [50, 25, 25]);
  const direct = splitCommissionLedgers(40, { isDirectContract: true });
  assert.deepEqual([direct.baseYuan, direct.supplyYuan, direct.demandYuan], [40, 0, 0]);
  const odd = splitCommissionLedgers(33.33);
  assert.equal(Math.round((odd.baseYuan + odd.supplyYuan + odd.demandYuan) * 100), 3333);
  const zero = splitCommissionLedgers(0);
  assert.deepEqual([zero.baseYuan, zero.supplyYuan, zero.demandYuan], [0, 0, 0]);
});

test("策略钳制：越界费率截断进共识域，非法值回落默认，存量旧策略被钳进新域", () => {
  const p = normalizeCommissionPolicy({ functionalRate: 9, experientialRate: -1, directRate: 0.5, capYuanPerOrder: Number.NaN } as never);
  assert.equal(p.functionalRate, 0.1);
  assert.equal(p.experientialRate, 0.1);
  assert.equal(p.directRate, 0.05);
  assert.equal(p.capYuanPerOrder, 450);
  const legacy = normalizeCommissionPolicy({ functionalRate: 0.11, experientialRate: 0.16, hybridRate: 0.14 } as never);
  assert.equal(legacy.functionalRate, 0.1);
  assert.equal(legacy.experientialRate, 0.12);
  assert.equal(legacy.hybridRate, 0.1);
  const zero = computeCommission(0, {});
  assert.equal(zero.commissionCents, 0);
});
