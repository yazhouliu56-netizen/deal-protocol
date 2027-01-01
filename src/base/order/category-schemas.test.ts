import { test } from "node:test";
import assert from "node:assert/strict";
import { CANONICAL_CATEGORIES } from "./canonical-categories.ts";
import {
  CATEGORY_SCHEMAS,
  getCategorySchema,
  mergeDbGuideQuestions,
  petTypeFromAmmoValue,
  petTypeToAmmoValue,
  projectCategoryToGuidedFields,
  projectSchemaForCategoryInput,
} from "./category-schemas/index.ts";

test("全类目 Schema 齐备：每个 Canonical 类目恰有一份确定性 Schema", () => {
  for (const cat of CANONICAL_CATEGORIES) {
    const schema = getCategorySchema(cat.id);
    assert.ok(schema, `${cat.id} 缺 Schema`);
    assert.equal(schema.categoryId, cat.id);
    assert.ok(schema.slots.length >= 2, `${cat.id} 槽位过少`);
  }
  assert.equal(Object.keys(CATEGORY_SCHEMAS).length, CANONICAL_CATEGORIES.length);
});

test("槽位规范：key 唯一、label 2~6 字无问句壳、选择型槽位必有 shortcuts", () => {
  for (const cat of CANONICAL_CATEGORIES) {
    const schema = getCategorySchema(cat.id)!;
    const seen = new Set<string>();
    for (const slot of schema.slots) {
      assert.equal(seen.has(slot.key), false, `${cat.id} 重复 key ${slot.key}`);
      seen.add(slot.key);
      assert.ok(slot.label.length >= 2 && slot.label.length <= 6, `${cat.id}.${slot.key} label 过长: ${slot.label}`);
      assert.equal(/请问|哪种|？|\?/.test(slot.label), false, `${cat.id}.${slot.key} label 含问句壳: ${slot.label}`);
      if (slot.widget === "chips" || slot.widget === "toggle" || slot.widget === "time_slot") {
        assert.ok(slot.options.length >= 2, `${cat.id}.${slot.key} 选择型槽位缺 options`);
      }
    }
  }
});

test("跑腿正式收录 weight 与 fragileConfirm（价格正则按值匹配零风险）", () => {
  const keys = getCategorySchema("errand")!.slots.map((s) => s.key);
  for (const k of ["pickupAddress", "deliveryAddress", "itemInfo", "weight", "fragileConfirm", "contactMethod"]) {
    assert.ok(keys.includes(k), `errand 缺槽位 ${k}`);
  }
});

test("设计服务/居家轻养老/适老维修/陪伴交友新建 Schema 关键槽位齐备", () => {
  const designKeys = getCategorySchema("design_service")!.slots.map((s) => s.key);
  for (const k of ["delivery_format", "poster_size", "visual_style", "core_copy"]) assert.ok(designKeys.includes(k), `design 缺 ${k}`);
  const elderKeys = getCategorySchema("elder_companion")!.slots.map((s) => s.key);
  for (const k of ["duration", "elder_mobility", "care_focus", "home_rules"]) assert.ok(elderKeys.includes(k), `elder 缺 ${k}`);
  // 第4B刀：教长辈用手机挂号防骗预设（companionship 既有 chips 槽位追加，不新增槽位）
  const companionship = getCategorySchema("elder_companion")!.slots.find((s) => s.key === "companionship")!;
  assert.ok(companionship.options.includes("教长辈用手机挂号与防骗"), "elder companionship 缺手机教学预设");
  const agingKeys = getCategorySchema("aging_retrofit")!.slots.map((s) => s.key);
  for (const k of ["renovation_area", "safety_needs", "door_circuit"]) assert.ok(agingKeys.includes(k), `aging 缺 ${k}`);
  const companionKeys = getCategorySchema("companion")!.slots.map((s) => s.key);
  assert.ok(companionKeys.includes("duration"), "companion 缺 duration");
});

test("宠物前台中文选项冻结且与旧弹药 dog/cat 双向映射", () => {
  const petType = getCategorySchema("pet_care")!.slots.find((s) => s.key === "petType")!;
  assert.deepEqual([...petType.options], ["猫咪", "狗狗", "其他小宠"]);
  assert.equal(petTypeToAmmoValue("猫咪"), "cat");
  assert.equal(petTypeToAmmoValue("狗狗"), "dog");
  assert.equal(petTypeToAmmoValue("其他小宠"), "other");
  assert.equal(petTypeToAmmoValue("cat"), "cat");
  assert.equal(petTypeFromAmmoValue("dog"), "狗狗");
  assert.equal(petTypeFromAmmoValue("cat"), "猫咪");
  assert.equal(petTypeFromAmmoValue("狗狗"), "狗狗");
  assert.equal(petTypeToAmmoValue("兔子"), null);
  assert.equal(petTypeFromAmmoValue("fish"), null);
});

test("服务时长槽位冻结 key=duration 且无 companionTime 残留", () => {
  for (const id of ["massage", "care_companion", "elder_companion", "companion", "housekeeping", "home_organizing", "pet_care"]) {
    const keys = getCategorySchema(id)!.slots.map((s) => s.key);
    assert.ok(keys.includes("duration"), `${id} 缺 duration`);
  }
  for (const cat of CANONICAL_CATEGORIES) {
    const keys = getCategorySchema(cat.id)!.slots.map((s) => s.key);
    assert.equal(keys.includes("companionTime"), false, `${cat.id} 不应残留 companionTime`);
  }
});

test("投影为 GuidedField[] 形状且 duration 归一出口不变（360→360 分钟（6 小时））", () => {
  const fields = projectCategoryToGuidedFields("massage", { duration: "360", serviceItem: "全身SPA" });
  assert.ok(fields.length >= 2);
  for (const f of fields) {
    assert.equal(typeof f.key, "string");
    assert.equal(typeof f.question, "string");
    assert.equal(Array.isArray(f.options), true);
    assert.equal(typeof f.required, "boolean");
    assert.equal(typeof f.value, "string");
  }
  const dur = fields.find((f) => f.key === "duration");
  assert.equal(dur?.value, "360 分钟（6 小时）");
  assert.equal(fields.find((f) => f.key === "serviceItem")?.value, "全身SPA");
  assert.equal(fields.some((f) => /请问|哪种/.test(f.question)), false);
});

test("投影宠物旧值翻译：dog→狗狗（冻结中文），选项恒为中文冻结集", () => {
  const fields = projectCategoryToGuidedFields("pet_care", { petType: "dog" });
  assert.equal(fields.find((f) => f.key === "petType")?.value, "狗狗");
  assert.deepEqual(fields.find((f) => f.key === "petType")?.options, ["猫咪", "狗狗", "其他小宠"]);
});

test("DB 合并降级：同键整条丢弃、companionTime→duration 别名、独有键才追加", () => {
  const current = projectCategoryToGuidedFields("care_companion", { duration: "360" });
  const merged = mergeDbGuideQuestions(current, [
    { key: "companionTime", question: "陪护时长", options: ["半天"], required: true },
    { key: "hospital", question: "旧医院问法", options: [], required: true },
    { key: "dbOnly", question: "数据库独有题", options: ["甲", "乙"], required: false },
  ], "");
  assert.equal(merged.filter((f) => f.key === "duration").length, 1);
  assert.equal(merged.find((f) => f.key === "duration")?.value, "360 分钟（6 小时）");
  assert.equal(merged.some((f) => f.key === "companionTime"), false);
  assert.equal(merged.find((f) => f.key === "hospital")?.question, "就诊医院");
  assert.ok(merged.some((f) => f.key === "dbOnly"));
  // 宠物 DB 旧选项同键丢弃：冻结中文不被覆盖
  const petCurrent = projectCategoryToGuidedFields("pet_care");
  const petMerged = mergeDbGuideQuestions(petCurrent, [
    { key: "petType", question: "是哪种宠物？", options: ["dog", "cat"], required: true },
  ], "");
  assert.deepEqual(petMerged.find((f) => f.key === "petType")?.options, ["猫咪", "狗狗", "其他小宠"]);
});

test("自由文本投影入口：海报类输入稳定落到设计服务 Schema；未知类目回 null", () => {
  const hit = projectSchemaForCategoryInput("平面设计");
  assert.equal(hit?.categoryId, "design_service");
  assert.ok(hit?.fields.some((f) => f.key === "core_copy"));
  assert.equal(projectSchemaForCategoryInput("上门美甲"), null);
  assert.deepEqual(projectCategoryToGuidedFields("nope" as never), []);
});
