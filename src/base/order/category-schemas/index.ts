/**
 * Canonical 类目 Schema 总装与投影出口（架构根治第 1 刀）。
 * - CATEGORY_SCHEMAS 为唯一确定性槽位字典（分片文件按域维护，索引只做总装）；
 * - projectCategoryToGuidedFields 把冻结 Schema 直接投影为前端认识的 GuidedField[]
 *   （question 即短 label、value 由调用方已填值回填、duration 经既有归一出口），
 *   供第 2 刀 interpret 装配接管时一键调用，本刀不改现有装配控制权；
 * - petType 前台中文选项与旧弹药 dog/cat 的边界映射收口于此（纯函数双向）。
 */
import { normalizeCategoryKey, resolveCanonicalCategory, type CanonicalCategoryId } from "../canonical-categories";
import { extractGuidedValue, formatDurationMinutes, normalizeGuidedWidget, parseDurationMinutes, type GuidedField } from "../publish-draft";
import { ELDER_COMPANION_SCHEMA, ERRAND_SCHEMA, HOME_ORGANIZING_SCHEMA, HOUSEKEEPING_SCHEMA, PET_CARE_SCHEMA } from "./home";
import { AGING_RETROFIT_SCHEMA, APPLIANCE_REPAIR_SCHEMA, PC_ASSEMBLY_SCHEMA, RENOVATION_SCHEMA } from "./repair";
import { CARE_COMPANION_SCHEMA, COMPANION_SCHEMA, MASSAGE_SCHEMA, MEETUP_SCHEMA } from "./people";
import { COPYWRITING_SCHEMA, DESIGN_SERVICE_SCHEMA, VIDEO_EDITING_SCHEMA } from "./online";
import type { CategorySchemaDef } from "./types";

export type { CategorySchemaDef, CategorySlotSchema, CategorySlotWidget } from "./types";

const ALL_SCHEMAS: readonly CategorySchemaDef[] = [
  HOUSEKEEPING_SCHEMA,
  ELDER_COMPANION_SCHEMA,
  ERRAND_SCHEMA,
  HOME_ORGANIZING_SCHEMA,
  PET_CARE_SCHEMA,
  AGING_RETROFIT_SCHEMA,
  APPLIANCE_REPAIR_SCHEMA,
  RENOVATION_SCHEMA,
  PC_ASSEMBLY_SCHEMA,
  CARE_COMPANION_SCHEMA,
  MASSAGE_SCHEMA,
  MEETUP_SCHEMA,
  COMPANION_SCHEMA,
  DESIGN_SERVICE_SCHEMA,
  VIDEO_EDITING_SCHEMA,
  COPYWRITING_SCHEMA,
];

export const CATEGORY_SCHEMAS: Readonly<Record<CanonicalCategoryId, CategorySchemaDef>> = Object.fromEntries(
  ALL_SCHEMAS.map((s) => [s.categoryId, s]),
) as Record<CanonicalCategoryId, CategorySchemaDef>;

/** 按 Canonical ID 取冻结 Schema（未知回 null）。 */
export function getCategorySchema(categoryId: string): CategorySchemaDef | null {
  return (CATEGORY_SCHEMAS as Record<string, CategorySchemaDef | undefined>)[categoryId] ?? null;
}

/** duration 值归一：裸数/文本时长统一经既有出口（如 360 →「360 分钟（6 小时）」）。 */
function normalizeDurationValue(raw: string): string {
  const parsed = parseDurationMinutes(raw);
  return parsed === null ? raw : formatDurationMinutes(parsed);
}

/**
 * 冻结 Schema → GuidedField[] 投影（供前端 GuidedWidget 与第 2 刀 interpret 装配共用）。
 * values 为已确定值（客户端确认/语料抽取），按 key 回填；duration 自动归一。
 */
export function projectCategoryToGuidedFields(
  categoryId: CanonicalCategoryId,
  values: Record<string, string> = {},
): GuidedField[] {
  const schema = getCategorySchema(categoryId);
  if (!schema) return [];
  return schema.slots.map((slot) => {
    const raw = values[slot.key] ?? "";
    // 宠物边界：旧值 dog/cat（或中文短名）在投影出口统一译为冻结中文展示值
    const translated = categoryId === "pet_care" && slot.key === "petType" && raw ? (petTypeFromAmmoValue(raw) ?? raw) : raw;
    return {
      key: slot.key,
      question: slot.label,
      options: [...slot.options],
      required: slot.required,
      value: slot.key === "duration" && translated ? normalizeDurationValue(translated) : translated,
      widget: slot.widget,
      ...(slot.multiple ? { multiple: true } : {}),
      ...(slot.step != null ? { step: slot.step } : {}),
    };
  });
}

/**
 * 自由文本/历史类目名 → Canonical Schema 投影（先唯一解析类目，再投影槽位）。
 * 无命中回 null，保持调用方原有兜底链（如 DB 模板/通用指南）不被误伤。
 */
export function projectSchemaForCategoryInput(
  input: string | null | undefined,
  values: Record<string, string> = {},
): { categoryId: CanonicalCategoryId; fields: GuidedField[] } | null {
  const cat = resolveCanonicalCategory(input);
  if (!cat) return null;
  return { categoryId: cat.id, fields: projectCategoryToGuidedFields(cat.id, values) };
}

/** 宠物类型边界映射：前台中文（猫咪/狗狗/其他小宠）→ 旧弹药底层值（cat/dog/other）。 */
export function petTypeToAmmoValue(frontValue: string | null | undefined): "cat" | "dog" | "other" | null {
  const v = String(frontValue ?? "").trim().toLowerCase();
  if (["cat", "猫咪", "猫"].includes(v)) return "cat";
  if (["dog", "狗狗", "狗"].includes(v)) return "dog";
  if (["other", "其他小宠", "其他"].includes(v)) return "other";
  return null;
}

/** 宠物类型边界映射（反向）：旧弹药底层值（cat/dog/other）→ 前台中文展示值。 */
export function petTypeFromAmmoValue(ammoValue: string | null | undefined): "猫咪" | "狗狗" | "其他小宠" | null {
  const mapped = petTypeToAmmoValue(ammoValue);
  if (mapped === "cat") return "猫咪";
  if (mapped === "dog") return "狗狗";
  if (mapped === "other") return "其他小宠";
  return null;
}

/** DB guide_questions 历史键别名（归一键 → Canonical 冻结键）。 */
const DB_GUIDE_KEY_ALIASES: Readonly<Record<string, string>> = { companiontime: "duration" };

/**
 * DB 模板引导合并（根治第 2 刀 route 降级语义，纯函数可测）：
 * Canonical/已有字段为唯一结构源——同键 DB 行整条丢弃（不并集选项、不覆盖值，宠物旧选项随之失效）；
 * DB 独有键才追加（历史键先经别名映射，如 companionTime→duration）；已有值优先，空缺再从语料抽取。
 */
export function mergeDbGuideQuestions(
  current: readonly GuidedField[],
  dbQuestions: readonly Record<string, unknown>[],
  corpus = "",
): GuidedField[] {
  const out: GuidedField[] = [];
  const seen = new Set<string>();
  for (const f of current) {
    if (!seen.has(f.key)) {
      seen.add(f.key);
      out.push(f);
    }
  }
  for (const raw of dbQuestions.slice(0, 8)) {
    if (!raw || typeof raw !== "object") continue;
    const rawKey = typeof raw.key === "string" ? raw.key.trim().slice(0, 32) : "";
    if (!rawKey) continue;
    const key = DB_GUIDE_KEY_ALIASES[normalizeCategoryKey(rawKey)] ?? rawKey;
    if (seen.has(key)) continue;
    const question = typeof raw.question === "string" ? raw.question.trim().slice(0, 120) : "";
    if (!question) continue;
    const options = Array.isArray(raw.options)
      ? (raw.options as unknown[]).filter((o): o is string => typeof o === "string").map((o) => o.slice(0, 40)).slice(0, 8)
      : [];
    seen.add(key);
    const widget = normalizeGuidedWidget(raw.widget);
    out.push({
      key,
      question,
      options,
      required: raw.required === true,
      value: extractGuidedValue(options, corpus) || "",
      ...(widget ? { widget } : {}),
      ...(typeof raw.step === "number" ? { step: raw.step } : {}),
    });
  }
  return out;
}
