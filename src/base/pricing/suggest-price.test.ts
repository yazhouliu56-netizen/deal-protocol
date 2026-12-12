/** 10 批参考定价考卷：条件增减、依据可解释、低预算分级、地板拦截。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyBudget, suggestPrice } from "./suggest-price.ts";

test("看护：基础价 + 术后 +20% + 卧床 +50% 逐项叠加且依据可读", () => {
  const s = suggestPrice({
    category: "看护陪诊",
    guidedValues: { careType: "术后康复护理", patientInfo: "老人卧床不能自理" },
  });
  // 240 × 1.2 × 1.5 = 432 → round5 = 430
  assert.equal(s.recommendedYuan, 430);
  assert.ok(s.basis.some((b) => b.includes("基础")));
  assert.ok(s.basis.some((b) => b.includes("术后康复护理")));
  assert.ok(s.basis.some((b) => b.includes("卧床")));
  assert.ok(s.maxYuan >= s.recommendedYuan && s.minYuan < s.recommendedYuan);
});

test("跑腿：超重 +30% 与易碎备注；无条件时回落基础区间", () => {
  const plain = suggestPrice({ category: "同城跑腿", guidedValues: {} });
  assert.equal(plain.recommendedYuan, 45);
  const heavy = suggestPrice({
    category: "同城跑腿",
    guidedValues: { weight: "5kg以上", itemInfo: "易碎品" },
  });
  assert.equal(heavy.recommendedYuan, 60); // 45×1.3=58.5→round5=60
  assert.ok(heavy.basis.some((b) => b.includes("超重")));
});

test("装修：包工包料 ×1.8 与高敏 +25% 叠加", () => {
  const s = suggestPrice({
    category: "装修维修",
    guidedValues: { materials: "包工包料", highRiskWork: "涉及高压电工" },
  });
  assert.equal(s.recommendedYuan, 6750); // 3000×1.8×1.25
});

test("低预算分级：地板下拦截、地板上低价预警、充裕柔和提示", () => {
  const s = suggestPrice({ category: "看护陪诊", guidedValues: {} });
  assert.equal(classifyBudget(s.floorYuan - 1, s).kind, "belowFloor");
  assert.equal(classifyBudget(Math.floor(s.minYuan * 0.5), s).kind, "belowRange");
  assert.equal(classifyBudget(s.maxYuan * 2, s).kind, "aboveRange");
  assert.equal(classifyBudget(s.recommendedYuan, s).kind, "ok");
  assert.equal(classifyBudget(0, s).kind, "ok");
});
