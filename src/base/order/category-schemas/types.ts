/**
 * Canonical 类目确定性槽位 Schema 类型（架构根治第 1 刀）。
 * 每个槽位：唯一英文标准 key、2~6 字中文短 label、预设快捷 options；
 * required 仅供状态机决定下一轮优先引导顺序，绝不作为发布硬门禁。
 * 服务时长槽位一律冻结 key=duration（归一出口见 publish-draft.formatDurationMinutes）。
 */
import type { CanonicalCategoryId } from "../canonical-categories";

export type CategorySlotWidget = "text" | "chips" | "toggle" | "number_step" | "time_slot" | "stage_ratio";

export interface CategorySlotSchema {
  /** 唯一标准键（英文冻结；时长恒为 duration）。 */
  key: string;
  /** 2~6 字简洁中文标签，禁问句壳（无「请问/哪种/？」）。 */
  label: string;
  /** 前端微件类型，与 GuidedWidgetKind 同口径。 */
  widget: CategorySlotWidget;
  /** 优先引导标记（仅排序用，不阻断发布）。 */
  required: boolean;
  /** 预设快捷选项（选择型槽位至少 2 项；文本型可为空，options 仅作快捷项）。 */
  options: readonly string[];
  /** 引导节奏步序（1 定性 / 2 核心约束 / 3 时间地点 / 4 预算 / 5 收尾）。 */
  step?: number;
  /** 第2A刀：多选槽位（如 home_rules）——预设可叠加勾选并保留自定义补充，缺省单选不受影响。 */
  multiple?: boolean;
}

/** 第2A刀冷启动居家通用禁忌预设（简洁大白话，多类目共用同一槽位 home_rules）。 */
export const HOME_RULES_OPTIONS = [
  "优先同性别服务者",
  "家中有宠物",
  "室内有人吸烟",
  "无电梯需爬楼",
  "不接受推销",
] as const;

export interface CategorySchemaDef {
  categoryId: CanonicalCategoryId;
  slots: readonly CategorySlotSchema[];
}
