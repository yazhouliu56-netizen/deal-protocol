import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_CORE_SKILL_TAGS,
  assessSkillsRiskByRules,
  capCoreSkillTags,
  extractSkillTagsByRules,
  mergeRiskTier,
  skillsGateFor,
} from "./skills-audit.ts";

test("批11：核心标签收口最多 3 个（去重保序截断）", () => {
  assert.equal(MAX_CORE_SKILL_TAGS, 3);
  assert.deepEqual(capCoreSkillTags(["日常保洁", "收纳整理", "家电维修", "水电维修"]), ["日常保洁", "收纳整理", "家电维修"]);
  assert.deepEqual(capCoreSkillTags([" 家电维修 ", "家电维修", "", "日常保洁"]), ["家电维修", "日常保洁"]);
  assert.deepEqual(capCoreSkillTags([]), []);
});

test("规则风险：法定持证/高敏关键词 → high", () => {
  assert.equal(assessSkillsRiskByRules("持高压电工证，做配电箱安装"), "high");
  assert.equal(assessSkillsRiskByRules("我是外科医生，能陪诊"), "high");
  assert.equal(assessSkillsRiskByRules("会开叉车，能搬货"), "high");
});

test("规则风险：经验型技能 → medium；日常杂活 → low", () => {
  assert.equal(assessSkillsRiskByRules("空调加氟维修三年经验"), "medium");
  assert.equal(assessSkillsRiskByRules("日常保洁收纳整理"), "low");
  assert.equal(assessSkillsRiskByRules(""), "low");
});

test("保守合并：LLM 分级不得低于规则分级", () => {
  assert.equal(mergeRiskTier("high", "low"), "high");
  assert.equal(mergeRiskTier("low", "medium"), "medium");
});

test("标签抽取：词表命中优先；无命中按标点切分兜底", () => {
  assert.deepEqual(extractSkillTagsByRules("会日常保洁和收纳整理"), ["日常保洁", "收纳整理"]);
  assert.deepEqual(extractSkillTagsByRules("陪老人散步，帮忙买菜"), ["陪老人散步", "帮忙买菜"]);
  assert.deepEqual(extractSkillTagsByRules("  "), []);
});

test("门禁位：仅 high 为 CERT_REQUIRED", () => {
  assert.equal(skillsGateFor("high"), "CERT_REQUIRED");
  assert.equal(skillsGateFor("medium"), "OPEN");
  assert.equal(skillsGateFor("low"), "OPEN");
});
