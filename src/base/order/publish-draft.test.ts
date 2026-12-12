import { test } from "node:test";
import assert from "node:assert/strict";
import {
  dedupeGuidedFields,
  emptyDraft,
  formatDurationMinutes,
  MAX_PHOTO_FACTS,
  mergeDraft,
  missingOf,
  nextQuestion,
  normalizeDraft,
  parseDurationMinutes,
  scrubStaleDurationFromNote,
  semanticSlotOf,
  type GuidedField,
} from "./publish-draft.ts";

test("normalizeDraft: 非法形状回空草稿", () => {
  assert.deepEqual(normalizeDraft(null), emptyDraft());
  assert.deepEqual(normalizeDraft("xxx"), emptyDraft());
  assert.deepEqual(normalizeDraft({}), emptyDraft());
});

test("normalizeDraft: 毒丸围栏（超长截断/预算取严）", () => {
  const d = normalizeDraft({ category: "  上门做饭  ", budgetYuan: -50, note: "x".repeat(500) });
  assert.equal(d.category, "上门做饭");
  assert.equal(d.budgetYuan, 0);
  assert.ok(d.note.length <= 120);
  assert.equal(normalizeDraft({ budget: "abc" }).budgetYuan, 0);
  assert.equal(normalizeDraft({ budget: "200" }).budgetYuan, 200);
});

test("mergeDraft: 非空覆盖 + 照片事实并入note", () => {
  const prev = { ...emptyDraft(), category: "保洁", note: "带工具" };
  const m = mergeDraft(prev, normalizeDraft({ time: "明天", budgetYuan: 100 }), ["双开门冰箱", "", "  "]);
  assert.equal(m.category, "保洁");
  assert.equal(m.time, "明天");
  assert.equal(m.budgetYuan, 100);
  assert.ok(m.note.includes("双开门冰箱"));
  assert.equal(MAX_PHOTO_FACTS, 3);
});

test("missingOf/nextQuestion: 缺项追问优先级", () => {
  assert.deepEqual(missingOf(emptyDraft()), ["category", "time", "area", "budget"]);
  assert.equal(nextQuestion([]), null);
  const q = nextQuestion(["time", "budget"]);
  assert.ok(q && q.includes("什么时候"));
});

test("11 批语义槽位：三行全身spa 归一为一条，性别偏好/时长各自独立不丢失", () => {
  const F = (key: string, question: string, value: string, options: string[] = [], required = false): GuidedField => ({ key, question, options, required, value });
  const out = dedupeGuidedFields([
    F("serviceItem", "想做哪个项目？", "全身spa", ["全身推拿", "全身SPA"], true),
    F("projectName", "具体服务项目是什么？", "全身spa"),
    F("serviceType", "想做的项目", "全身spa"),
    F("duration", "服务时长多久？", "360", ["60分钟"], true),
    F("therapistPref", "对技师有什么偏好？", "", ["不限", "女性技师优先", "男性技师优先"]),
    F("genderPref", "希望男技师还是女技师？", "", ["男技师优先", "女技师优先"], true),
  ]);
  assert.equal(out.filter((g) => semanticSlotOf(g) === "service_item").length, 1);
  assert.equal(out.find((g) => semanticSlotOf(g) === "service_item")?.value, "全身spa");
  const dur = out.find((g) => semanticSlotOf(g) === "duration");
  assert.equal(dur?.value, "360 分钟（6 小时）");
  const gen = out.filter((g) => semanticSlotOf(g) === "gender_pref");
  assert.equal(gen.length, 1);
  assert.ok(gen[0].options.includes("女性技师优先") && gen[0].options.includes("女技师优先"));
  assert.equal(gen[0].required, true);
});

test("11 批时长解析与规范：纯数字/小时/分钟/半天", () => {
  assert.equal(parseDurationMinutes("360"), 360);
  assert.equal(parseDurationMinutes("6"), 360);
  assert.equal(parseDurationMinutes("6小时"), 360);
  assert.equal(parseDurationMinutes("90分钟"), 90);
  assert.equal(parseDurationMinutes("半天"), 240);
  assert.equal(formatDurationMinutes(360), "360 分钟（6 小时）");
  assert.equal(formatDurationMinutes(90), "90 分钟（1.5 小时）");
  const scrubbed = scrubStaleDurationFromNote("全身推拿60分钟，肩颈放松", 360);
  assert.ok(!scrubbed.includes("60 分钟（6 小时）服务") && scrubbed.includes("360 分钟（6 小时）"));
});