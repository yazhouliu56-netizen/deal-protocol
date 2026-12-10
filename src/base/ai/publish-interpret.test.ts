import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assembleInterpret,
  buildUserText,
  interpretSystemPrompt,
  parseInterpretJson,
} from "./publish-interpret.ts";
import { emptyDraft } from "../order/publish-draft.ts";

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
  assert.ok(r.question && r.question.includes("什么时候"));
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
    { cat: "上门按摩推拿", scene: "上门按摩", guidedKey: "serviceType", stageTitle: "服务完成" },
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
    assert.ok(r.guidedFields.length >= 2 && r.guidedFields.length <= 4, c.cat);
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
