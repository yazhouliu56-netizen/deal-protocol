/** 第3-2刀四维难度统一定价考卷：16 标准品类全映射 + 长尾四维动态定档 + 计费方式口径。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { CANONICAL_CATEGORIES } from "../order/canonical-categories.ts";
import { resolvePricingDifficultyTier } from "./difficulty-tiers.ts";

test("16 标准品类全映射：每类由 canonical id 精确落档且标签/计费齐全", () => {
  assert.equal(CANONICAL_CATEGORIES.length, 16);
  for (const cat of CANONICAL_CATEGORIES) {
    const r = resolvePricingDifficultyTier({ canonicalCategoryId: cat.id });
    assert.ok(["L1", "L2", "L3", "L4"].includes(r.tier), `${cat.id} -> ${r.tier}`);
    assert.equal(r.canonicalCategoryId, cat.id);
    assert.ok(r.tierLabel.startsWith(r.tier), `${cat.id} label=${r.tierLabel}`);
    assert.ok(r.billingStyle === "duration_package" || r.billingStyle === "fixed_project", cat.id);
  }
});

test("档位分配与四维语义一致：轻享计时 / 标准套餐 / 按项锁价 / 重型综合定档", () => {
  const tierOf = (id: string) => resolvePricingDifficultyTier({ canonicalCategoryId: id }).tier;
  // L1：纯陪伴聊天 / 日常跑腿走计时透明参考
  assert.equal(tierOf("companion"), "L1");
  assert.equal(tierOf("elder_companion"), "L1");
  assert.equal(tierOf("errand"), "L1");
  // L2：精致家政 / 日常整理 / 就医陪诊 / 宠物上门按标准时长套餐
  assert.equal(tierOf("housekeeping"), "L2");
  assert.equal(tierOf("home_organizing"), "L2");
  assert.equal(tierOf("care_companion"), "L2");
  assert.equal(tierOf("pet_care"), "L2");
  // L3：适老改造 / 水电维修 / 电脑装机 / 视频设计文稿按项锁价
  assert.equal(tierOf("aging_retrofit"), "L3");
  assert.equal(tierOf("appliance_repair"), "L3");
  assert.equal(tierOf("pc_assembly"), "L3");
  assert.equal(tierOf("design_service"), "L3");
  assert.equal(tierOf("video_editing"), "L3");
  assert.equal(tierOf("copywriting"), "L3");
  // L4：大户型复合装修综合定档
  assert.equal(tierOf("renovation"), "L4");
  // 计费方式：L1/L2 时长套餐、L3/L4 按项/综合定价
  assert.equal(resolvePricingDifficultyTier({ canonicalCategoryId: "errand" }).billingStyle, "duration_package");
  assert.equal(resolvePricingDifficultyTier({ canonicalCategoryId: "housekeeping" }).billingStyle, "duration_package");
  assert.equal(resolvePricingDifficultyTier({ canonicalCategoryId: "aging_retrofit" }).billingStyle, "fixed_project");
  assert.equal(resolvePricingDifficultyTier({ canonicalCategoryId: "renovation" }).billingStyle, "fixed_project");
});

test("类目文本解析：中文名/别名经 canonical 解析落同档", () => {
  assert.equal(resolvePricingDifficultyTier({ category: "适老维修" }).tier, "L3");
  assert.equal(resolvePricingDifficultyTier({ category: "居家轻养老陪伴" }).tier, "L1");
  assert.equal(resolvePricingDifficultyTier({ category: "陪同就医" }).tier, "L2");
  assert.equal(resolvePricingDifficultyTier({ category: "装修维修" }).tier, "L4");
});

test("长尾未知需求四维动态定档：低分 L1、高分 L4、中间平滑过渡", () => {
  const low = resolvePricingDifficultyTier({
    category: "陌生单次陪聊散步",
    factors: { complexity: 1, effort: 1, risk: 1, customization: 1 },
  });
  assert.equal(low.tier, "L1");
  const mid = resolvePricingDifficultyTier({
    category: "陌生上门服务",
    factors: { complexity: 3, effort: 3, risk: 2, customization: 3 },
  });
  assert.equal(mid.tier, "L2");
  const high = resolvePricingDifficultyTier({
    category: "陌生全屋定制改造",
    factors: { complexity: 5, effort: 4, risk: 4, customization: 5 },
  });
  assert.equal(high.tier, "L4");
  assert.equal(high.billingStyle, "fixed_project");
  assert.ok(high.tierLabel.startsWith("L4"));
});

test("高风险信号兜底：未知需求 + R3 至少 L3，不被低分因子压穿", () => {
  const r = resolvePricingDifficultyTier({
    category: "陌生高空作业",
    factors: { complexity: 2, effort: 2, risk: 1, customization: 2 },
    riskTier: "R3",
  });
  assert.equal(r.tier, "L3");
});

test("未知需求无因子证据：回落 L2 标准套餐兜底，不臆测高档", () => {
  const r = resolvePricingDifficultyTier({ category: "完全陌生的需求" });
  assert.equal(r.tier, "L2");
  assert.equal(r.billingStyle, "duration_package");
});
