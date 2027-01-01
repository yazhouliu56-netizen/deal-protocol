import { test } from "node:test";
import assert from "node:assert/strict";
import {
  appendGuidedCustomValue,
  normalizeGuidedFields,
  resolveIndustryGuide,
  toggleGuidedMultiValue,
} from "./publish-draft.ts";
import { resolveIndustryGuide as resolveIndustryGuideDirect } from "./publish-industry-guides.ts";

test("第2A刀：冷启动行业指南含禁垫资红线（每条≤80字、≤4条），抽离模块与原出口同源", () => {
  const cases: Array<[string, string]> = [
    ["居家轻养老陪伴", "elder"],
    ["看护陪诊", "care"],
    ["家政保洁", "housekeeping"],
    ["家电维修", "appliance"],
    ["同城跑腿代买", "errand"],
  ];
  for (const [corpus, key] of cases) {
    const g = resolveIndustryGuide(corpus);
    const direct = resolveIndustryGuideDirect(corpus);
    assert.equal(g.key, key, `${corpus} 应命中 ${key}，实际 ${g.key}`);
    assert.equal(direct.key, g.key, "抽离模块与 publish-draft 再导出必须同源");
    const all = [...g.responsibilities, ...g.breachNotes].join("\n");
    assert.ok(all.includes("垫付"), `${key} 指南须写明禁垫付：${all}`);
    assert.ok(g.responsibilities.length <= 4 && g.breachNotes.length <= 4, `${key} 条数超限`);
    for (const line of [...g.responsibilities, ...g.breachNotes]) {
      assert.ok(line.length <= 80, `${key} 单条超 80 字（${line.length}）：${line}`);
    }
  }
  const careAll = [...resolveIndustryGuide("看护陪诊").responsibilities].join("\n");
  assert.ok(careAll.includes("洗浴"), "陪诊/照护指南须写明不含洗浴等侵入行为");
  const hkAll = [...resolveIndustryGuide("家政保洁").responsibilities].join("\n");
  assert.ok(hkAll.includes("高空"), "家政指南须写明不含高空爬梯");
});

test("第2A刀：home_rules 多选 60 字放宽至 180 且 multiple 保留，普通字段仍限 60", () => {
  const longRules = "优先同性别服务者；家中有宠物；室内有人吸烟；无电梯需爬楼；不接受推销；忌油漆味怕猫毛额外再补充说明；请勿在室内喷洒香水；宠物请勿放出笼子";
  assert.ok(longRules.length > 60, "样例须超过旧 60 字上限");
  const out = normalizeGuidedFields([
    { key: "home_rules", question: "居家禁忌", options: ["优先同性别服务者"], value: longRules, multiple: true },
    { key: "scope", question: "保洁范围", options: [], value: "保洁范围说明".repeat(10) },
    { key: "home_rules_array", question: "居家禁忌", options: [], value: ["家中有宠物", "不接受推销"] },
  ]);
  const rules = out?.find((f) => f.key === "home_rules");
  assert.equal(rules?.multiple, true);
  assert.ok((rules?.value.length ?? 0) > 60, "home_rules 不得被 60 字截断");
  assert.ok(rules?.value.includes("不接受推销"), rules?.value);
  const scope = out?.find((f) => f.key === "scope");
  assert.equal(scope?.value.length, 60, "普通字段仍保持 60 字上限");
});

test("第2A刀：多选切换与自定义叠加纯函数（互不覆盖、去重）", () => {
  assert.equal(
    toggleGuidedMultiValue("家中有宠物；自定义备注", "优先同性别服务者"),
    "家中有宠物；自定义备注；优先同性别服务者",
  );
  assert.equal(toggleGuidedMultiValue("优先同性别服务者；家中有宠物", "优先同性别服务者"), "家中有宠物");
  assert.equal(appendGuidedCustomValue("优先同性别服务者", "怕油漆味"), "优先同性别服务者；怕油漆味");
  assert.equal(appendGuidedCustomValue("优先同性别服务者；怕油漆味", "怕油漆味"), "优先同性别服务者；怕油漆味");
  assert.equal(appendGuidedCustomValue("", "怕油漆味"), "怕油漆味");
});
