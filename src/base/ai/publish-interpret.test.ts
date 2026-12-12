import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assembleInterpret,
  buildUserText,
  interpretSystemPrompt,
  parseInterpretJson,
} from "./publish-interpret.ts";
import { emptyDraft, resolveGuidedWidget } from "../order/publish-draft.ts";

test("parseInterpretJson: 合法JSON→草稿，毒丸→null", () => {
  const d = parseInterpretJson('{"category":"保洁","budgetYuan":150}');
  assert.equal(d?.category, "保洁");
  assert.equal(d?.budgetYuan, 150);
  assert.equal(parseInterpretJson("not json"), null);
  assert.equal(parseInterpretJson('{"a":1}'), null);
  assert.equal(parseInterpretJson('{"note":"x".repeat}'), null);
});

test("buildUserText: 历史拼接截断", () => {
  assert.equal(buildUserText(["a"], "b"), "a\nb");
  assert.ok(buildUserText([], "x".repeat(2000)).length <= 800);
});

test("assembleInterpret: 合并+追问+来源标记", () => {
  const r = assembleInterpret(emptyDraft(), { category: "维修", time: "", area: "", budgetYuan: 0, note: "" }, ["挂机空调"]);
  assert.equal(r.source, "llm");
  assert.deepEqual(r.missing, ["time", "area", "budget"]);
  // 10 批五步节奏：维修先定性（故障现象 step1）在时间（step3）之前
  assert.ok(r.question && r.question.includes("故障现象"));
  assert.ok(r.draft.note.includes("挂机空调"));
  const r2 = assembleInterpret(emptyDraft(), null, []);
  assert.equal(r2.source, "rules");
  assert.ok(r2.question && r2.question.includes("哪类服务"));
  assert.ok(interpretSystemPrompt().includes("budgetYuan"));
});

test("5A 行业分化：四行业引导/阶段/预览侧重点互不相同（规则兜底）", () => {
  const cases: Array<{ cat: string; scene: string; guidedKey: string; stageTitle: string }> = [
    { cat: "同城跑腿取文件", scene: "同城跑腿", guidedKey: "pickupAddress", stageTitle: "取送交接" },
    { cat: "陪诊看护老人", scene: "看护陪诊", guidedKey: "patientInfo", stageTitle: "到院打卡陪诊" },
    { cat: "装修刷墙施工", scene: "装修维修", guidedKey: "workArea", stageTitle: "质保尾款" },
    { cat: "上门按摩推拿", scene: "上门按摩", guidedKey: "serviceItem", stageTitle: "服务完成" },
  ];
  const seenGuided = new Set<string>();
  for (const c of cases) {
    const r = assembleInterpret(
      emptyDraft(),
      { category: c.cat, time: "明天下午", area: "朝阳区", budgetYuan: 200, note: "" },
      [],
    );
    assert.equal(r.domainProfile.scene, c.scene, c.cat);
    assert.ok(r.domainProfile.focusTags.length >= 2, c.cat);
    assert.ok(r.guidedFields.some((g) => g.key === c.guidedKey), `${c.cat} guided`);
    assert.ok(r.guidedFields.length >= 2 && r.guidedFields.length <= 6, c.cat);
    assert.ok(r.suggestedStages.some((s) => s.title === c.stageTitle), `${c.cat} stages`);
    assert.equal(r.suggestedStages.reduce((s, x) => s + x.weightPct, 0), 100, c.cat);
    assert.ok(r.liveProtocolPreview.title.includes("智能协议"), c.cat);
    assert.ok(r.liveProtocolPreview.responsibilities.length >= 1, c.cat);
    assert.ok(r.liveProtocolPreview.breachNotes.length >= 1, c.cat);
    seenGuided.add(r.guidedFields.map((g) => g.key).join(","));
  }
  assert.equal(seenGuided.size, 4, "四行业引导问题集合必须互不相同");
});

test("5A LLM 升维字段优先且经围栏收口；毒丸回落行业规则", () => {
  const good = assembleInterpret(
    emptyDraft(),
    { category: "同城跑腿", time: "", area: "", budgetYuan: 0, note: "易碎品" },
    [],
    {
      domainProfile: { scene: "同城跑腿", focusTags: ["超时赔付"] },
      guidedFields: [{ key: "itemInfo", question: "物品贵重吗？", options: ["易碎品"], required: true, value: "易碎品" }],
      suggestedStages: [{ title: "交接", weightPct: 100, acceptance: "核销" }],
      liveProtocolPreview: { title: "跑腿单", responsibilities: ["按时送达"], acceptanceRules: ["核销"], breachNotes: ["超时赔付"] },
    },
  );
  assert.deepEqual(good.domainProfile.focusTags, ["超时赔付"]);
  assert.equal(good.guidedFields[0].value, "易碎品");
  assert.equal(good.liveProtocolPreview.title, "跑腿单");

  const poison = assembleInterpret(
    emptyDraft(),
    { category: "上门按摩", time: "", area: "", budgetYuan: 0, note: "" },
    [],
    { domainProfile: 42, guidedFields: "nope", suggestedStages: [{ title: "x", weightPct: -5 }], liveProtocolPreview: null },
  );
  assert.equal(poison.domainProfile.scene, "上门按摩");
  assert.ok(poison.guidedFields.length >= 2);
  assert.equal(poison.suggestedStages.reduce((s, x) => s + x.weightPct, 0), 100);
  assert.ok(poison.liveProtocolPreview.title.includes("智能协议"));
});

test("5A 引导值抽取：备注命中快捷选项即回填 value", () => {
  const r = assembleInterpret(
    emptyDraft(),
    { category: "装修维修", time: "下周", area: "海淀区", budgetYuan: 5000, note: "需要包工包料，涉及高压电工" },
    [],
  );
  const byKey = Object.fromEntries(r.guidedFields.map((g) => [g.key, g.value]));
  assert.equal(byKey.materials, "包工包料");
  assert.equal(byKey.highRiskWork, "涉及高压电工");
});

test("6 声明式微件白名单：合法保留、非法/注入丢弃、规则层自带类型", () => {
  const r = assembleInterpret(
    emptyDraft(),
    { category: "装修维修", time: "下周", area: "海淀区", budgetYuan: 5000, note: "" },
    [],
    {
      guidedFields: [
        { key: "a", question: "包工包料？", options: ["包工包料"], required: true, value: "", widget: "toggle" },
        { key: "b", question: "注入题", options: ["x"], required: false, value: "", widget: "<script>alert(1)</script>" },
        { key: "c", question: "别名题", options: [], required: false, value: "", component: "number_step" },
      ],
    },
  );
  const byKey = Object.fromEntries(r.guidedFields.map((g) => [g.key, g.widget]));
  assert.equal(byKey.a, "toggle");
  assert.equal(byKey.b, undefined, "非法微件类型必须丢弃（回落推导）");
  assert.equal(byKey.c, "number_step", "component 别名应被接受");
  assert.equal(resolveGuidedWidget({ widget: "toggle", options: [] }), "toggle");
  assert.equal(resolveGuidedWidget({ widget: undefined, options: ["x"] }), "chips");
  assert.equal(resolveGuidedWidget({ widget: undefined, options: [] }), "text");
  assert.equal(resolveGuidedWidget({ widget: "evil" as never, options: [] }), "text");

  // 规则层：行业引导自带声明类型
  const rules = assembleInterpret(
    emptyDraft(),
    { category: "上门按摩", time: "", area: "", budgetYuan: 0, note: "" },
    [],
  );
  assert.equal(rules.guidedFields.find((g) => g.key === "supplies")?.widget, "toggle");
  const errand = assembleInterpret(
    emptyDraft(),
    { category: "同城跑腿", time: "", area: "", budgetYuan: 0, note: "" },
    [],
  );
  assert.equal(errand.guidedFields.find((g) => g.key === "deadline")?.widget, "time_slot");
});

test("6 拍照联动：现场事实进引导项-siteFacts，每期验收与预览同步对比照要求", () => {
  const r = assembleInterpret(
    emptyDraft(),
    { category: "卫生间维修", time: "明天下午", area: "幸福家园", budgetYuan: 300, note: "" },
    ["卫生间漏水，墙面霉斑", "水管接口锈蚀"],
  );
  const site = r.guidedFields.find((g) => g.key === "siteFacts");
  assert.ok(site, "应产出现场识别引导项");
  assert.ok(site.value.includes("漏水") && site.value.includes("锈蚀"));
  assert.ok(r.suggestedStages.every((s) => s.acceptance.includes("对比照片")), "每期验收须含对比照");
  assert.ok(
    r.liveProtocolPreview.acceptanceRules.some((x) => x.includes("对比照片")),
    "预览验收规则须含对比照",
  );
  // 无照片时不产出、不改写验收（引用口径：无对比照片字样）
  const none = assembleInterpret(
    emptyDraft(),
    { category: "卫生间维修", time: "明天下午", area: "幸福家园", budgetYuan: 300, note: "" },
    [],
  );
  assert.equal(none.guidedFields.some((g) => g.key === "siteFacts"), false);
  assert.ok(none.suggestedStages.every((s) => !s.acceptance.includes("现场对比照片")));
});

test("8A 鬼打墙防重：队列轮换，上一轮刚问过的题不连播（队列≥2）", () => {
  // 10 批五步节奏：定性故障（step1）在时间（step3）之前；上一轮已问故障时须轮换到时间题
  const guided = [
    { key: "fault", question: "是什么故障现象？", options: [], required: true, value: "", widget: "text" as const },
  ];
  const first = assembleInterpret(
    emptyDraft(),
    { category: "家电维修", time: "", area: "海淀区", budgetYuan: 200, note: "" },
    [],
    { guidedFields: guided },
  );
  assert.equal(first.question, "是什么故障现象？");
  const rotated = assembleInterpret(
    emptyDraft(),
    { category: "家电维修", time: "", area: "海淀区", budgetYuan: 200, note: "" },
    [],
    { guidedFields: guided },
    null,
    "是什么故障现象？",
  );
  assert.equal(rotated.question, "希望什么时候上门检修？", "上一轮问过定性题，本轮必须换到下一项，不许连播原句");
});

test("8C 意图切换：整句品类词触发 switch_demand，整单重置且新品类名绝不进 area", async () => {
  const { detectIntentSwitch } = await import("../order/publish-draft.ts");
  const prev = { category: "上门按摩", time: "明天下午", area: "幸福家园", budgetYuan: 150, note: "全身推拿90分钟，女性技师优先" };
  assert.equal(detectIntentSwitch(prev, "同城跑腿").switch, true);
  assert.equal(detectIntentSwitch(prev, "同城跑腿").newCategoryLabel, "同城跑腿");
  assert.equal(detectIntentSwitch(prev, "换成找人修空调").switch, true);
  assert.equal(detectIntentSwitch(prev, "肩颈调理45分钟").switch, false, "同品类内作答不误判");
  assert.equal(detectIntentSwitch(emptyDraft(), "同城跑腿").switch, false, "首单无切换概念");

  // 装配：LLM 把新品类名误填进 area（截图原样故障）→ switch 时必须清洗 + 旧上下文全清
  const r = assembleInterpret(
    prev,
    { category: "同城跑腿", time: "", area: "同城跑腿", budgetYuan: 0, note: "同城跑腿" },
    [],
    undefined,
    [{ key: "serviceType", question: "想做哪个项目？", options: [], required: true, value: "全身推拿60分钟", widget: "chips" }],
    null,
    { previousCategory: "上门按摩", newCategoryLabel: "同城跑腿", rawText: "同城跑腿" },
  );
  assert.equal(r.intentAction, "switch_demand");
  assert.equal(r.previousCategory, "上门按摩");
  assert.equal(r.draft.category, "同城跑腿");
  assert.equal(r.draft.area, "", "新品类名绝不许落进服务地点");
  assert.equal(r.draft.budgetYuan, 0, "旧预算不继承");
  assert.ok(!r.draft.note.includes("同城跑腿"), "note 不得被品类词污染");
  assert.ok(r.guidedFields.some((g) => g.key === "pickupAddress"), "新品类引导重建（取件地址）");
  assert.ok(!r.guidedFields.some((g) => g.key === "serviceType"), "旧引导项已清除");
  assert.ok(r.suggestedStages.every((s) => !s.title.includes("技师")), "旧分期已清除");
  assert.ok(r.domainProfile?.scene.includes("跑腿"));

  // LLM 回声旧上下文（category=上门按摩、time=90分钟）时，整句切换仍强制新类目并清零
  const echo = assembleInterpret(
    prev,
    { category: "上门按摩", time: "90分钟", area: "", budgetYuan: 150, note: "女性技师优先" },
    [],
    undefined,
    null,
    null,
    { previousCategory: "上门按摩", newCategoryLabel: "同城跑腿", rawText: "同城跑腿" },
  );
  assert.equal(echo.draft.category, "同城跑腿");
  assert.equal(echo.draft.time, "");
  assert.equal(echo.draft.budgetYuan, 0);
  assert.equal(echo.draft.note, "");
  assert.ok(echo.guidedFields.some((g) => g.key === "pickupAddress"));
});

test("8A 单一数据源：客户端已确认值按 key 保留（LLM 整表重写不覆盖）+ 语料兜底回填", () => {
  const r = assembleInterpret(
    emptyDraft(),
    { category: "同城跑腿", time: "明天下午", area: "国贸", budgetYuan: 40, note: "物品易碎品" },
    [],
    {
      guidedFields: [
        { key: "itemInfo", question: "是什么物品？贵重或易碎吗？", options: ["普通物品", "易碎品"], required: true, value: "" },
        { key: "deadline", question: "希望多久送到？", options: ["1小时内", "半天内"], required: false, value: "" },
      ],
    },
    [
      { key: "itemInfo", question: "是什么物品？贵重或易碎吗？", options: ["普通物品", "易碎品"], required: true, value: "易碎品" },
    ],
  );
  const byKey = Object.fromEntries(r.guidedFields.map((g) => [g.key, g.value]));
  assert.equal(byKey.itemInfo, "易碎品", "用户已确认值优先于 LLM 空值");
  // 语料兜底：note 含「易碎品」时 deadline 无命中保持空（不误填）
  assert.equal(byKey.deadline, "");
});
