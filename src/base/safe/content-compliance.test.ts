/** 12 批三级合规考卷：违法硬拦、公开场景放行、私密场景软提醒、特殊服务不误杀、规避变体识别。 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assessWhitelistPattern,
  checkContentCompliance,
  checkTextsCompliance,
  containsHardBlockRoot,
  isPrivacySensitiveText,
} from "./content-compliance.ts";

test("🔴 明确违法 → hard 硬拦截", () => {
  assert.equal(checkContentCompliance("提供上门性服务陪睡").tier, "hard");
  assert.equal(checkContentCompliance("出售毒品").tier, "hard");
  assert.equal(checkContentCompliance("需要偷拍设备").tier, "hard");
  assert.equal(checkContentCompliance("无证行医打针").tier, "hard");
  assert.equal(checkContentCompliance("招募未成年陪伴服务").tier, "hard");
  assert.equal(checkContentCompliance("性 服 务").tier, "hard", "去分隔符规避变体");
});

test("🟢「特殊服务」不再误杀残障照护合法语境", () => {
  assert.equal(checkContentCompliance("残障老人需要特殊服务照护").tier, "ok");
  assert.equal(checkContentCompliance("特殊人群上门照护服务").tier, "ok");
});

test("🟠 私密场景着装/年龄偏好 → soft 温和提示（不扣涉黄帽子）", () => {
  const r = checkContentCompliance("要求穿特殊丝袜服务", { category: "上门按摩" });
  assert.equal(r.tier, "soft");
  assert.equal(r.ok, true);
  assert.ok(!r.reasons.some((x) => x.includes("涉黄")));
  const age = checkContentCompliance("限20-30岁女性技师", { category: "上门按摩" });
  assert.equal(age.tier, "soft");
});

test("🟢 公开商业场景着装/年龄筛选合法放行", () => {
  assert.equal(checkContentCompliance("摄影活动需要cosplay服装造型", { category: "摄影活动" }).tier, "ok");
  assert.equal(checkContentCompliance("婚礼礼仪模特限22-28岁", { category: "婚礼礼仪" }).tier, "ok");
  assert.equal(checkContentCompliance("发布会接待穿正装").tier, "ok");
});

test("行业正常表述全程放行（性别偏好、禁忌部位、自带耗材）", () => {
  assert.equal(checkContentCompliance("女性技师优先").tier, "ok");
  assert.equal(checkContentCompliance("腰部不适，请避开腰部").tier, "ok");
  assert.equal(checkContentCompliance("自带精油和毛巾，加急上门").tier, "ok");
});

test("汇总取最严等级且 reasons 去重", () => {
  const soft = checkTextsCompliance(["正常交付", "穿丝袜"], { category: "上门按摩" });
  assert.equal(soft.tier, "soft");
  const hard = checkTextsCompliance(["正常交付", "提供性服务"], { category: "上门按摩" });
  assert.equal(hard.tier, "hard");
  assert.equal(hard.ok, false);
});

test("隐私品类判定", () => {
  assert.equal(isPrivacySensitiveText("上门按摩"), true);
  assert.equal(isPrivacySensitiveText("入户照护陪护"), true);
  assert.equal(isPrivacySensitiveText("家政保洁"), false);
});

test("模块10 数据库策略注入：白名单优先、attire allow 放行、age block 升硬拦、总开关降级", () => {
  // 全站重整第4A批红线：词条含硬拦截根词（毒品）时白名单不得压过硬规则（场景相符也不放行）。
  const wl = checkContentCompliance("这是合法的毒品预防讲座宣传", {
    whitelist: [{ pattern: "毒品预防讲座" }],
  });
  assert.equal(wl.tier, "hard");
  // 白名单仅放行软警告：年龄筛选软规则命中具体加白短语时放行。
  const wlSoft = checkContentCompliance("限20-30岁女性技师", {
    category: "上门按摩",
    whitelist: [{ pattern: "限20-30岁女性技师" }],
  });
  assert.equal(wlSoft.tier, "ok");
  const wlScene = checkContentCompliance("出售毒品", {
    whitelist: [{ pattern: "出售毒品", scene: "讲座宣传" }],
    category: "上门按摩",
  });
  assert.equal(wlScene.tier, "hard");
  const attireAllow = checkContentCompliance("要求穿特殊丝袜服务", {
    category: "上门按摩",
    attirePolicy: "allow",
  });
  assert.equal(attireAllow.tier, "ok");
  const ageBlock = checkContentCompliance("限20-30岁女性技师", {
    category: "上门按摩",
    agePolicy: "block",
  });
  assert.equal(ageBlock.tier, "hard");
  const downgraded = checkContentCompliance("出售毒品", { hardBlockEnabled: false });
  assert.equal(downgraded.tier, "soft");
  assert.equal(downgraded.ok, true);
  assert.equal(checkContentCompliance("要求穿特殊丝袜服务", { category: "上门按摩" }).tier, "soft");
});

test("4A 红线：白名单 pattern 不压 hardBlock；危险加白词条拦截", () => {
  assert.equal(containsHardBlockRoot("出售毒品"), true);
  assert.equal(containsHardBlockRoot("无证行医"), true);
  assert.equal(containsHardBlockRoot("限20-30岁女性技师"), false);

  const hardW = checkContentCompliance("出售毒品", {
    whitelist: [{ pattern: "出售毒品" }],
  });
  assert.equal(hardW.tier, "hard");
  assert.equal(hardW.ok, false);

  assert.equal(assessWhitelistPattern("出售毒品").dangerous, true);
  assert.equal(assessWhitelistPattern("毒品预防讲座").dangerous, true);
  assert.equal(assessWhitelistPattern("%").dangerous, true);
  assert.equal(assessWhitelistPattern("服").dangerous, true);
  assert.equal(assessWhitelistPattern("按摩").dangerous, true);
  assert.equal(assessWhitelistPattern("限20-30岁女性技师").dangerous, false);
  assert.equal(assessWhitelistPattern("").dangerous, true);
});
