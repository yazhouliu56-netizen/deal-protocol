import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assembleInterpret,
  buildUserText,
  interpretSystemPrompt,
  parseInterpretJson,
} from "./publish-interpret.ts";
import { emptyDraft, missingOf, resolveGuidedWidget } from "../order/publish-draft.ts";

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
  // 10 批五步节奏：维修先定性（step1）在时间（step3）之前；照片事实含「空调」已回填故障设备槽，故首问为故障现象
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
    assert.ok(r.guidedFields.length >= 2 && r.guidedFields.length <= 8, c.cat);
    assert.ok(r.suggestedStages.some((s) => s.title === c.stageTitle), `${c.cat} stages`);
    assert.equal(r.suggestedStages.reduce((s, x) => s + x.weightPct, 0), 100, c.cat);
    assert.ok(r.liveProtocolPreview.title.includes("智能协议"), c.cat);
    assert.ok(r.liveProtocolPreview.responsibilities.length >= 1, c.cat);
    assert.ok(r.liveProtocolPreview.breachNotes.length >= 1, c.cat);
    seenGuided.add(r.guidedFields.map((g) => g.key).join(","));
  }
  assert.equal(seenGuided.size, 4, "四行业引导问题集合必须互不相同");
});

test("根治第2刀：LLM 值按 Canonical key 回填（结构与标签来自 Schema）；毒丸回落行业规则", () => {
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
  // 结构翻转：LLM 自编 question「物品贵重吗？」被丢弃，标签恒为 Canonical「物品情况」
  assert.equal(good.guidedFields[0].key, "itemInfo");
  assert.equal(good.guidedFields[0].question, "物品情况");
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
  // 根治第2刀：LLM 自编键 a/b/c 不在 Canonical 键集，整条结构丢弃（空值也不落 supplement）；
  // 输出微件全部来自 Schema 冻结声明，注入串永不出现在结果中。
  assert.equal(byKey.a, undefined);
  assert.equal(byKey.b, undefined);
  assert.equal(byKey.c, undefined);
  assert.equal(byKey.materials, "chips");
  assert.equal(byKey.warranty, "time_slot");
  assert.equal(r.guidedFields.some((g) => String(g.widget ?? "").includes("script")), false);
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
  assert.equal(first.question, "故障设备");
  const rotated = assembleInterpret(
    emptyDraft(),
    { category: "家电维修", time: "", area: "海淀区", budgetYuan: 200, note: "" },
    [],
    { guidedFields: guided },
    null,
    "故障设备",
  );
  assert.equal(rotated.question, "故障现象", "上一轮问过定性题，本轮必须换到下一项，不许连播原句");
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

test("根治第2刀核心：线上交付源文件落交付方式槽，尺寸槽与预设选项稳定不丢不重复", () => {
  const r = assembleInterpret(
    emptyDraft(),
    { category: "设计服务", time: "本周内", area: "", budgetYuan: 200, note: "帮我设计一张活动促销海报，预算200元，线上交付源文件" },
    [],
    {
      guidedFields: [
        { key: "delivery_format", question: "交付方式", options: ["源文件交付"], required: true, value: "线上交付源文件", widget: "chips" },
        { key: "尺寸与交付（源文件）", question: "请问海报的尺寸比例或使用场景是怎样的？", options: [], required: false, value: "源文件不会做尺寸", widget: "text" },
      ],
    },
  );
  const byKey = Object.fromEntries(r.guidedFields.map((g) => [g.key, g]));
  assert.equal(byKey.delivery_format?.value, "线上交付源文件");
  assert.deepEqual(byKey.delivery_format?.options, ["源文件交付", "在线预览交付", "源文件加预览"]);
  const poster = r.guidedFields.filter((g) => g.key === "poster_size");
  assert.equal(poster.length, 1, "尺寸要求槽不得重复");
  assert.equal(poster[0].question, "尺寸要求");
  assert.deepEqual(poster[0].options, ["A4竖版", "A3竖版", "横版海报", "正方形"]);
  assert.equal(poster[0].value, "", "源文件值绝不误吞进尺寸槽");
  assert.equal(new Set(r.guidedFields.map((g) => g.key)).size, r.guidedFields.length, "key 不得重复");
  assert.ok(byKey.specialReq?.value.includes("源文件不会做尺寸"), "未知键补充统一落 specialReq");
  assert.ok(interpretSystemPrompt([{ key: "delivery_format", label: "交付方式", options: ["源文件交付"] }]).includes("冻结槽位清单"));
  assert.ok(interpretSystemPrompt([{ key: "delivery_format", label: "交付方式", options: ["源文件交付"] }]).includes("budgetYuan"));
});

test("根治第2刀：轻养老/适老/跑腿/宠物新结构生效，未命中类目走原 LLM 链兜底", () => {
  const base = { time: "明天下午", area: "海淀区", budgetYuan: 200, note: "" };
  const elder = assembleInterpret(emptyDraft(), { category: "居家轻养老陪伴", ...base }, []);
  for (const k of ["duration", "elder_mobility", "care_focus", "home_rules"]) {
    assert.ok(elder.guidedFields.some((g) => g.key === k), `elder 缺 ${k}`);
  }
  const aging = assembleInterpret(emptyDraft(), { category: "适老维修", ...base }, []);
  for (const k of ["renovation_area", "safety_needs", "door_circuit"]) {
    assert.ok(aging.guidedFields.some((g) => g.key === k), `aging 缺 ${k}`);
  }
  const errand = assembleInterpret(emptyDraft(), { category: "同城跑腿", ...base }, []);
  for (const k of ["weight", "fragileConfirm"]) {
    assert.ok(errand.guidedFields.some((g) => g.key === k), `errand 缺 ${k}`);
  }
  const pet = assembleInterpret(emptyDraft(), { category: "宠物寄养喂养", ...base }, [], {
    guidedFields: [{ key: "petType", question: "是哪种宠物？", options: ["dog", "cat"], value: "dog" }],
  });
  const petType = pet.guidedFields.find((g) => g.key === "petType");
  assert.equal(petType?.value, "狗狗");
  assert.deepEqual(petType?.options, ["猫咪", "狗狗", "其他小宠"]);
  // null 兜底：非标类目沿用原 LLM 整表链，但问题经硬语法清洗收敛为短标签（根治第 3 刀）
  const unknown = assembleInterpret(emptyDraft(), { category: "上门美甲", ...base }, [], {
    guidedFields: [{ key: "nailStyle", question: "做什么款式？", options: ["法式"], required: true, value: "法式美甲" }],
  });
  const nail = unknown.guidedFields.find((g) => g.key === "nailStyle");
  assert.equal(nail?.question, "款式");
  assert.equal(nail?.value, "法式美甲");
});

test("根治第3刀：deliveryMode=online 提示词约束 + 纯线上免地点 + 在线文案模板 + smartPromises 兜底", () => {
  const prompt = interpretSystemPrompt(null, "online");
  assert.ok(prompt.includes("deliveryMode=online"));
  assert.ok(prompt.includes("严禁生成「按时上门」"));
  assert.ok(prompt.includes("smartPromises"));
  assert.ok(prompt.includes("budgetYuan"));
  // 纯线上免地点：missingOf 双口径（opts 与 draft 字段）均豁免 area
  const noArea = { category: "设计服务", time: "本周内", area: "", budgetYuan: 200, note: "" };
  assert.equal(missingOf(noArea, { deliveryMode: "online" }).includes("area"), false);
  assert.equal(missingOf({ ...noArea, onlineOnly: true }).includes("area"), false);
  assert.equal(missingOf(noArea, { deliveryMode: "onsite" }).includes("area"), true);
  const r = assembleInterpret(
    emptyDraft(),
    { category: "平面设计", time: "本周内", area: "", budgetYuan: 200, note: "帮我设计一张活动促销海报" },
    [],
    {
      liveProtocolPreview: {
        title: "海报设计协议",
        responsibilities: ["技师须按时上门并提供真实准确的地址", "按约定内容履约"],
        acceptanceRules: ["在线确认成果"],
        breachNotes: ["逾期未交付按约定处理"],
      },
    },
    null,
    null,
    null,
    { deliveryMode: "online" },
  );
  assert.equal(r.missing.includes("area"), false, "纯线上不因缺地点阻断");
  assert.equal(r.liveProtocolPreview.responsibilities.some((t) => /按时上门|真实准确/.test(t)), false);
  assert.ok(r.liveProtocolPreview.responsibilities.some((t) => /在线|源文件/.test(t)), "应注入干净在线条款");
  assert.ok(r.smartPromises.length >= 3, "smartPromises 兜底非空");
  assert.ok(r.smartPromises.some((t) => t.includes("源文件")));
  // LLM 自带 smartPromises 经围栏收口（去重，上限 4）
  const custom = assembleInterpret(emptyDraft(), { category: "同城跑腿", time: "今天", area: "国贸", budgetYuan: 40, note: "" }, [], {
    smartPromises: ["贵重物品单独拍照留底", "贵重物品单独拍照留底", "送到后当面核对再签字"],
  });
  assert.deepEqual(custom.smartPromises, ["贵重物品单独拍照留底", "送到后当面核对再签字"]);
});

test("根治第3刀：null 长尾硬清洗（口语壳剥除短标签 + 选项不足降级文本）与 onsite 文案保留", () => {
  const r = assembleInterpret(emptyDraft(), { category: "上门美甲", time: "今天", area: "海淀", budgetYuan: 100, note: "" }, [], {
    guidedFields: [
      { key: "nailStyle2", question: "请问是哪种美甲风格？", options: ["法式"], required: true, value: "", widget: "chips" },
    ],
  });
  const f = r.guidedFields.find((g) => g.key === "nailStyle2");
  assert.equal(f?.question, "美甲风格");
  assert.equal(f?.widget, "text", "选项不足 2 项的选择型槽位降级为文本输入");
  const onsite = assembleInterpret(
    emptyDraft(),
    { category: "同城跑腿", time: "今天", area: "国贸", budgetYuan: 40, note: "" },
    [],
    { liveProtocolPreview: { title: "跑腿协议", responsibilities: ["按约定时间到达现场取件并核销"], acceptanceRules: ["双端核销"], breachNotes: [] } },
    null,
    null,
    null,
    { deliveryMode: "onsite" },
  );
  assert.ok(onsite.liveProtocolPreview.responsibilities.some((t) => t.includes("到达现场")));
});

test("第2A刀：home_rules 多选值超 60 字不被截断且 multiple 透传（家政冷启动）", () => {
  const longRules = "优先同性别服务者；家中有宠物；室内有人吸烟；无电梯需爬楼；不接受推销；忌油漆味额外补充说明；请勿在室内喷洒香水；宠物请勿放出笼子";
  const r = assembleInterpret(
    emptyDraft(),
    { category: "家政保洁", time: "今天", area: "国贸", budgetYuan: 200, note: "" },
    [],
    { guidedFields: [{ key: "home_rules", value: longRules }] },
  );
  const f = r.guidedFields.find((g) => g.key === "home_rules");
  assert.ok(f, "家政类目须有 home_rules 槽位");
  assert.equal(f?.multiple, true, "home_rules 须为多选槽位");
  assert.ok((f?.value.length ?? 0) > 60, `多选值不应被 60 字截断，实际长度 ${f?.value.length}`);
  assert.ok(f?.value.includes("不接受推销"), f?.value);
  assert.ok(f?.options.includes("优先同性别服务者"), "预设须含优先同性别服务者");
});
