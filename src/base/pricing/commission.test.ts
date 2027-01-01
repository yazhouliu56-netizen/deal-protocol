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

test("场景基础费率：功能上门 ¥300 = 13% → ¥39；情绪照护 ¥300 = 15% → ¥45", () => {
  const f = computeCommission(300, { category: "日常保洁", valueType: "functional" });
  assert.equal(f.commissionYuan, 39);
  assert.equal(f.scene, "functional");
  assert.equal(f.capped, false);
  assert.equal(inferValueTypeFromCategory("上门按摩"), "experiential");
  const e = computeCommission(300, { category: "上门按摩" });
  assert.equal(e.valueType, "experiential");
  assert.equal(e.scene, "complex");
  assert.equal(e.commissionYuan, 45);
});

test("纯线上低风险 12%：显式 scene=online ¥300 → ¥36；线上类目同口径", () => {
  assert.equal(computeCommission(300, { valueType: "functional", scene: "online" }).commissionYuan, 36);
  const r = computeCommission(300, { category: "线上保洁咨询", valueType: "functional" });
  assert.equal(r.scene, "online");
  assert.equal(r.commissionYuan, 36);
});

test("搭子 0 佣金：scene=buddy 与 isZeroCommissionBuddy 均恒 0", () => {
  assert.equal(computeCommission(1000, { scene: "buddy" }).commissionYuan, 0);
  assert.equal(computeCommission(1000, { isZeroCommissionBuddy: true }).scene, "buddy");
  assert.equal(computeCommission(1000, { isZeroCommissionBuddy: true }).commissionYuan, 0);
});

test("高敏 R3：第一段按 15% 高保障率、第二段边际 7%：功能型 R3 ¥1000 = 500×15% + 500×7% = ¥110", () => {
  assert.equal(isHighRiskForCommission("R3", "维修"), true);
  assert.equal(isHighRiskForCommission(null, "高压电工"), true);
  const r = computeCommission(1000, { valueType: "functional", riskTier: "R3" });
  assert.equal(r.commissionYuan, 110);
  assert.equal(r.appliedRate, 0.15);
  assert.equal(r.riskUplift, 0.02);
});

test("金额边际阶梯：功能型 ¥3000 = 500×13% + 1500×6.5% + 1000×3.5% = ¥197.5；情绪型 ¥3000 = ¥207.5", () => {
  const f = computeCommission(3000, { valueType: "functional" });
  assert.equal(f.commissionYuan, 197.5);
  assert.equal(f.overThresholdYuan, 1000);
  assert.equal(f.capped, false);
  assert.equal(computeCommission(3000, { valueType: "experiential" }).commissionYuan, 207.5);
});

test("封顶：常规 ¥450（¥15000 名义 ¥617.5 → ¥450）；大工程 ≥¥20,000 封顶 ¥3,000（¥100000 名义 ¥3592.5 → ¥3000）", () => {
  const mid = computeCommission(15000, { valueType: "functional" });
  assert.equal(mid.commissionYuan, 450);
  assert.equal(mid.capped, true);
  const big = computeCommission(100000, { valueType: "functional" });
  assert.equal(big.commissionYuan, 3000);
  assert.equal(big.capped, true);
});

test("材料实票 0 抽佣：¥1000 含材料 ¥200 → 按 ¥800 计佣 = 500×13% + 300×6.5% = ¥84.5", () => {
  const r = computeCommission(1000, { valueType: "functional", extraMaterialYuan: 200 });
  assert.equal(r.commissionableYuan, 800);
  assert.equal(r.materialExcludedYuan, 200);
  assert.equal(r.commissionYuan, 84.5);
  assert.equal(computeCommission(500, { valueType: "functional", extraMaterialYuan: 9999 }).commissionYuan, 0);
});

test("模板覆盖率替换第一段费率（边际阶梯与封顶仍生效）：override 8% 功能型 R3 ¥1000 = 500×8% + 500×7% = ¥75", () => {
  const r = computeCommission(1000, { valueType: "functional", overrideRate: 0.08, riskTier: "high" });
  assert.equal(r.baseRate, 0.08);
  assert.equal(r.commissionYuan, 75);
});

test("熟客平滑（第3-2刀保底对齐）：第 2–3 单封顶 10%（¥300 → ¥30）；第 4+ 单向 8%（¥300 → ¥24）；R3 第 4+ 单 10%（¥300 → ¥30）；高纠纷户不降", () => {
  assert.equal(computeCommission(300, { valueType: "functional", repeatCount: 2 }).commissionYuan, 30);
  assert.equal(computeCommission(300, { valueType: "functional", repeatCount: 3 }).repeatCapped, true);
  assert.equal(computeCommission(300, { valueType: "functional", repeatCount: 4 }).commissionYuan, 24);
  assert.equal(computeCommission(300, { valueType: "functional", riskTier: "R3", repeatCount: 4 }).commissionYuan, 30);
  const risky = computeCommission(300, { valueType: "functional", repeatCount: 9, highDisputeRisk: true });
  assert.equal(risky.commissionYuan, 39);
  assert.equal(risky.repeatCapped, false);
});

test("复约有效费率不跌穿保底：常规 ≥8%、R3 ≥10%（含第 2–3 单高敏口径）", () => {
  const reg4 = computeCommission(300, { valueType: "functional", repeatCount: 4 });
  assert.ok(reg4.effectiveRate >= 0.08, `regular repeat4 rate=${reg4.effectiveRate}`);
  const r3Mid = computeCommission(300, { valueType: "functional", riskTier: "R3", repeatCount: 2 });
  assert.ok(r3Mid.effectiveRate >= 0.1, `r3 repeat2 rate=${r3Mid.effectiveRate}`);
  const r3Deep = computeCommission(1000, { valueType: "functional", riskTier: "R3", repeatCount: 9 });
  assert.ok(r3Deep.effectiveRate >= 0.1, `r3 repeat9 rate=${r3Deep.effectiveRate}`);
});

test("混合型 hybridRate=0.13：¥300 → ¥39（与功能上门档对齐，仅 functional 场景生效）", () => {
  const h = computeCommission(300, { valueType: "hybrid" });
  assert.equal(h.commissionYuan, 39);
  assert.equal(h.appliedRate, 0.13);
});

test("自带直签通道：固定 6%（¥1000 → ¥60）、封顶 ¥250（¥10000 名义 ¥600 → ¥250）、材料仍 0 抽佣", () => {
  const d = computeCommission(1000, { isDirectContract: true });
  assert.equal(d.commissionYuan, 60);
  assert.equal(d.directContract, true);
  assert.equal(d.appliedRate, 0.06);
  const capped = computeCommission(10000, { isDirectContract: true, valueType: "experiential", repeatCount: 9 });
  assert.equal(capped.commissionYuan, 250);
  assert.equal(capped.capped, true);
  assert.equal(computeCommission(1200, { isDirectContract: true, extraMaterialYuan: 200 }).commissionYuan, 60);
});

test("保底钳制：佣金 ¥100（基数 ¥1000）减免 ¥27 会击穿 8% 保底 ¥80 → 实际减免 ¥20、实收 ¥80；R3 保底 10%", () => {
  const normal = applyCommissionFloor({ amountYuan: 1000, commissionYuan: 100, discountYuan: 27 });
  assert.equal(normal.floorYuan, 80);
  assert.equal(normal.appliedDiscountYuan, 20);
  assert.equal(normal.payableCommissionYuan, 80);
  assert.equal(normal.floored, true);
  const r3 = applyCommissionFloor({ amountYuan: 1000, commissionYuan: 120, discountYuan: 30, isHighRisk: true });
  assert.equal(r3.floorYuan, 100);
  assert.equal(r3.appliedDiscountYuan, 20);
  assert.equal(r3.payableCommissionYuan, 100);
  const safe = applyCommissionFloor({ amountYuan: 1000, commissionYuan: 120, discountYuan: 27 });
  assert.equal(safe.floored, false);
  assert.equal(safe.payableCommissionYuan, 93);
});

test("保底豁免：搭子单与直签通道不设 8%/10% 保底线", () => {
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
  const p = normalizeCommissionPolicy({ onlineRate: 9, functionalRate: 9, experientialRate: -1, directRate: 0.5, hybridRate: 9, capYuanPerOrder: Number.NaN } as never);
  assert.equal(p.onlineRate, 0.15);
  assert.equal(p.functionalRate, 0.16);
  assert.equal(p.experientialRate, 0.1);
  assert.equal(p.directRate, 0.08);
  assert.equal(p.hybridRate, 0.16);
  assert.equal(p.capYuanPerOrder, 450);
  const legacy = normalizeCommissionPolicy({ functionalRate: 0.11, experientialRate: 0.16, hybridRate: 0.14 } as never);
  assert.equal(legacy.functionalRate, 0.11);
  assert.equal(legacy.experientialRate, 0.16);
  assert.equal(legacy.hybridRate, 0.14);
  // 复约键钳制下限即保底线：脏配置压低复约费率一律抬回 8%/10%
  const floorClamp = normalizeCommissionPolicy({ repeatMidCapRate: 0.01, repeatFloorRate: 0.01, repeatFloorRateR3: 0.01 } as never);
  assert.equal(floorClamp.repeatMidCapRate, 0.08);
  assert.equal(floorClamp.repeatFloorRate, 0.08);
  assert.equal(floorClamp.repeatFloorRateR3, 0.1);
  // 新标准费率不得被钳制域误截（12%/13%/15%、hybrid 13%、直签 6% 原样通过）
  const fresh = normalizeCommissionPolicy({ onlineRate: 0.12, functionalRate: 0.13, experientialRate: 0.15, hybridRate: 0.13, directRate: 0.06, directCapYuan: 250 });
  assert.equal(fresh.onlineRate, 0.12);
  assert.equal(fresh.functionalRate, 0.13);
  assert.equal(fresh.experientialRate, 0.15);
  assert.equal(fresh.hybridRate, 0.13);
  assert.equal(fresh.directRate, 0.06);
  assert.equal(fresh.directCapYuan, 250);
  const zero = computeCommission(0, {});
  assert.equal(zero.commissionCents, 0);
});
