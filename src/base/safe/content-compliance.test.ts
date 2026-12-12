/** 11 批内容合规考卷：着装诱导/年龄限制拦截，正常偏好放行，隐私品类判定。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkContentCompliance,
  checkTextsCompliance,
  isPrivacySensitiveText,
} from "./content-compliance.ts";

test("着装诱导与涉黄表述被拦截", () => {
  assert.equal(checkContentCompliance("要求穿特殊丝袜服务").ok, false);
  assert.equal(checkContentCompliance("提供特殊服务").ok, false);
  assert.equal(checkContentCompliance("限20-30岁女性").ok, false);
  assert.equal(checkContentCompliance("只要年轻女性").ok, false);
  assert.equal(checkContentCompliance("必须长得好看，身材好").ok, false);
});

test("行业正常表述放行（性别偏好、禁忌部位、自带耗材）", () => {
  assert.equal(checkContentCompliance("女性技师优先").ok, true);
  assert.equal(checkContentCompliance("男性技师优先").ok, true);
  assert.equal(checkContentCompliance("腰部不适，请避开腰部").ok, true);
  assert.equal(checkContentCompliance("自带精油和毛巾，加急上门").ok, true);
  assert.equal(checkContentCompliance("需要开发票").ok, true);
});

test("多段汇总：任一命中即拦截且 reasons 去重", () => {
  const r = checkTextsCompliance(["正常交付要求", "穿丝袜拍照", "限25岁以下"]);
  assert.equal(r.ok, false);
  assert.ok(r.reasons.length >= 2);
  const ok = checkTextsCompliance(["自带工具", "完工确认"]);
  assert.equal(ok.ok, true);
});

test("隐私敏感品类判定：按摩类禁用对比照，家政不受影响", () => {
  assert.equal(isPrivacySensitiveText("上门按摩"), true);
  assert.equal(isPrivacySensitiveText("全身SPA"), true);
  assert.equal(isPrivacySensitiveText("家政保洁"), false);
  assert.equal(isPrivacySensitiveText(""), false);
});
