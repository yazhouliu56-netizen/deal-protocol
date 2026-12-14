/** 批11 三维抽佣考卷：价值维度/风险上调/高客单梯级递减/单笔封顶/覆盖率/策略钳制。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeCommission,
  inferValueTypeFromCategory,
  isHighRiskForCommission,
  normalizeCommissionPolicy,
} from "./commission.ts";

test("功能型 ¥300：11% 基础费率", () => {
  const r = computeCommission(300, { category: "日常保洁", valueType: "functional" });
  assert.equal(r.commissionYuan, 33);
  assert.equal(r.capped, false);
});

test("情绪型 ¥300：16% 基础费率；类目关键词可推断", () => {
  assert.equal(inferValueTypeFromCategory("上门按摩"), "experiential");
  const r = computeCommission(300, { category: "上门按摩" });
  assert.equal(r.valueType, "experiential");
  assert.equal(r.commissionYuan, 48);
});

test("高敏 R3 上调 +1.5%：功能型 R3 ¥1000 → 12.5%", () => {
  assert.equal(isHighRiskForCommission("R3", "维修"), true);
  assert.equal(isHighRiskForCommission(null, "高压电工"), true);
  const r = computeCommission(1000, { valueType: "functional", riskTier: "R3" });
  assert.equal(r.riskUplift, 0.015);
  assert.equal(r.commissionYuan, 125);
});

test("高客单梯级递减：功能型 ¥3000 = 1000×11% + 2000×5.5% = ¥220", () => {
  const r = computeCommission(3000, { valueType: "functional" });
  assert.equal(r.commissionYuan, 220);
  assert.equal(r.overThresholdYuan, 2000);
  assert.equal(r.capped, false);
});

test("单笔封顶 ¥300：情绪型 ¥3000 名义 ¥320 → 封顶 ¥300，有效费率 10%", () => {
  const r = computeCommission(3000, { valueType: "experiential" });
  assert.equal(r.commissionYuan, 300);
  assert.equal(r.capped, true);
  assert.equal(Math.round(r.effectiveRate * 1000) / 10, 10);
});

test("模板覆盖率替换基础费率（风险上调仍叠加）", () => {
  const r = computeCommission(1000, { valueType: "functional", overrideRate: 0.08, riskTier: "high" });
  assert.equal(r.baseRate, 0.08);
  assert.equal(r.commissionYuan, 95);
});

test("策略钳制：非法值回落默认，越界费率截断", () => {
  const p = normalizeCommissionPolicy({ functionalRate: 9, experientialRate: -1, capYuanPerOrder: Number.NaN } as never);
  assert.ok(p.functionalRate <= 0.5);
  assert.equal(p.experientialRate, 0);
  assert.equal(p.capYuanPerOrder, 300);
  const zero = computeCommission(0, {});
  assert.equal(zero.commissionCents, 0);
});
