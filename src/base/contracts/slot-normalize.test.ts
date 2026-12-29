import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanGuidedLabel, formatGuidedAnswer, guidedSlotHint, sameGuidedLabel } from "./slot-normalize.ts";
import { dedupeGuidedFields, semanticSlotOf, type GuidedField } from "../order/publish-draft.ts";

const F = (key: string, question: string, value = "", options: string[] = []): GuidedField => ({ key, question, options, required: false, value });

test("截图刀：三种海报尺寸/场景问法归一合并成 1 条「尺寸与场景」", () => {
  const variants = [
    F("posterSize1", "海报的尺寸比例或使用场景是怎样的？"),
    F("posterScene2", "海报的尺寸或使用场景是怎样的？", "竖版易拉宝尺寸688x1800mm"),
    F("请问海报的尺寸或使用场景是怎样的", "请问海报的尺寸或使用场景是怎样的？"),
  ];
  for (const v of variants) {
    assert.equal(cleanGuidedLabel(v.question), "尺寸与场景");
    assert.equal(semanticSlotOf(v), "size_scene");
    assert.equal(guidedSlotHint(v)?.label, "尺寸与场景");
  }
  const out = dedupeGuidedFields(variants);
  assert.equal(out.length, 1);
  assert.equal(out[0].value, "竖版易拉宝尺寸688x1800mm");
});

test("截图刀：问句壳剥离提取简洁短标签（请问/是怎样的/是什么/有什么要求）", () => {
  assert.equal(cleanGuidedLabel("请问海报的主色调是什么？"), "主色调");
  assert.equal(cleanGuidedLabel("请问您对设计风格有什么要求？"), "设计风格");
  assert.equal(cleanGuidedLabel("核心文案需要包含哪些？"), "核心文案");
  assert.equal(cleanGuidedLabel("是什么物品？"), "物品");
  assert.equal(cleanGuidedLabel("易碎吗？"), "易碎");
  assert.equal(cleanGuidedLabel("请问您对视觉风格有什么偏好？"), "视觉风格");
});

test("截图刀：快答气泡用短标签拼装，不再出现「关于『请问……』」生硬模板", () => {
  const text = formatGuidedAnswer({ key: "x", question: "请问海报的主色调是什么？" }, "清新自然");
  assert.equal(text, "主色调：清新自然");
  assert.ok(!text.includes("请问") && !text.includes("关于「"));
  assert.equal(formatGuidedAnswer({ key: "x", question: "海报的尺寸比例或使用场景是怎样的？" }, "竖版"), "尺寸与场景：竖版");
});

test("截图刀：近义短标签同槽合并、不同槽位不误合并", () => {
  assert.ok(sameGuidedLabel("海报的主色调是什么？", "主色调"));
  assert.ok(!sameGuidedLabel("海报的主色调是什么？", "海报的尺寸比例或使用场景是怎样的？"));
  const out = dedupeGuidedFields([
    F("styleA", "请问您对设计风格有什么要求？", "简约高级"),
    F("styleB", "您想要什么风格偏好？"),
    F("colorA", "请问海报的主色调是什么？", "清新自然"),
    F("sizeA", "海报的尺寸比例或使用场景是怎样的？", "竖版"),
  ]);
  assert.equal(out.filter((g) => semanticSlotOf(g) === "style_pref").length, 1);
  assert.equal(out.filter((g) => semanticSlotOf(g) === "color_pref").length, 1);
  assert.equal(out.filter((g) => semanticSlotOf(g) === "size_scene").length, 1);
  assert.equal(out.length, 3);
});
