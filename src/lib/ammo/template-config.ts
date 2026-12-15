import type { SupabaseClient } from "@supabase/supabase-js";

type Svc = SupabaseClient;

/**
 * 模块9 结构化模板配置读取（ammo_templates 为唯一权威源）：
 * - 按类目/文本匹配已启用模板（official/trial），merged 行自动跳转目标模板；
 * - pricing_config → 估价基准（校验数值域，非法回 null 由静态词表兜底）；
 * - guide_questions → GuidedField[]（白名单微件类型，非法逐条丢弃）。
 * 读路径不缓存（改库即生效；单行查询成本可忽略）。
 */

export type AmmoValueType = "functional" | "experiential" | "hybrid";

export interface AmmoPricingConfig {
  minYuan?: number;
  maxYuan?: number;
  recYuan?: number;
  floorYuan?: number;
  unitMinutes?: number;
  /** 批17B 模板质保天数（装修30/家电15/保洁7 种子默认，缺省0=无质保）；建约时快照进 terms。 */
  warrantyDays?: number;
  /** 批18 保养推荐周期天数（保洁30/家电180/看护30/按摩30/装修365 种子默认，缺省0=不唤醒）。 */
  maintenanceCycleDays?: number;
  commissionRateOverride?: number;
  experientialTiers?: { comfort?: number; premium?: number; bespoke?: number };
  [k: string]: unknown;
}

export interface AmmoTemplateConfig {
  ammoId: string;
  category: string;
  valueType: AmmoValueType;
  lifecycleStatus: string;
  /** 批17B 模板质保天数（pricing_config.warrantyDays 归一：正整数封顶3650，缺省0）。 */
  warrantyDays: number;
  /** 批18 保养推荐周期天数（pricing_config.maintenanceCycleDays 归一，缺省0=不唤醒）。 */
  maintenanceCycleDays: number;
  pricingConfig: AmmoPricingConfig;
  guideQuestions: Array<Record<string, unknown>>;
  aliases: string[];
  definition: Record<string, unknown> | null;
}

export interface TemplateBaseRange {
  min: number;
  max: number;
  rec: number;
  floorYuan?: number;
  unitMinutes?: number;
  label: string;
}

/** pricing_config → 估价基准（纯函数；字段非法逐个剔除，核心三值缺失回 null）。 */
export function pricingConfigToBase(
  pc: AmmoPricingConfig | null | undefined,
  fallbackLabel: string,
): TemplateBaseRange | null {
  if (!pc || typeof pc !== "object") return null;
  const num = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const min = num(pc.minYuan);
  const max = num(pc.maxYuan);
  const rec = num(pc.recYuan);
  if (min == null || max == null || rec == null) return null;
  const floor = num(pc.floorYuan);
  const unit = num(pc.unitMinutes);
  return {
    min: Math.min(min, rec, max),
    max: Math.max(min, rec, max),
    rec,
    ...(floor != null ? { floorYuan: floor } : {}),
    ...(unit != null ? { unitMinutes: Math.round(unit) } : {}),
    label: fallbackLabel,
  };
}

const ROW_COLS =
  "ammo_id, category, value_type, lifecycle_status, merged_into_ammo_id, pricing_config, guide_questions, aliases, definition, enabled";

/** 模板 pricing_config → 质保天数归一（纯函数；非法归 0）。 */
export function warrantyDaysFromPricingConfig(pc: AmmoPricingConfig | null | undefined): number {
  const n = Number(pc?.warrantyDays);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 3650) : 0;
}

/** 模板 pricing_config → 保养周期天数归一（纯函数；非法归 0）。 */
export function maintenanceCycleDaysFromPricingConfig(pc: AmmoPricingConfig | null | undefined): number {
  const n = Number(pc?.maintenanceCycleDays);
  return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 3650) : 0;
}

function toConfig(row: Record<string, unknown>): AmmoTemplateConfig {
  const vt = row.value_type === "experiential" || row.value_type === "hybrid" ? row.value_type : "functional";
  const pc = (row.pricing_config ?? {}) as AmmoPricingConfig;
  return {
    ammoId: String(row.ammo_id ?? ""),
    category: String(row.category ?? ""),
    valueType: vt,
    lifecycleStatus: String(row.lifecycle_status ?? "official"),
    warrantyDays: warrantyDaysFromPricingConfig(pc),
    maintenanceCycleDays: maintenanceCycleDaysFromPricingConfig(pc),
    pricingConfig: (row.pricing_config ?? {}) as AmmoPricingConfig,
    guideQuestions: Array.isArray(row.guide_questions) ? (row.guide_questions as Array<Record<string, unknown>>) : [],
    aliases: Array.isArray(row.aliases) ? (row.aliases as string[]) : [],
    definition: (row.definition ?? null) as Record<string, unknown> | null,
  };
}

/** 单行读取并解析 merged 跳转（最多跟两跳，防环）。 */
async function loadByAmmoIdResolved(svc: Svc, ammoId: string): Promise<AmmoTemplateConfig | null> {
  let current = ammoId;
  for (let hop = 0; hop < 3; hop++) {
    const { data } = await svc.from("ammo_templates").select(ROW_COLS).eq("ammo_id", current).maybeSingle();
    if (!data) return null;
    const row = data as Record<string, unknown>;
    if (row.lifecycle_status === "merged" && typeof row.merged_into_ammo_id === "string" && row.merged_into_ammo_id) {
      current = row.merged_into_ammo_id;
      continue;
    }
    if (row.enabled === false || row.lifecycle_status === "disabled") return null;
    return toConfig(row);
  }
  return null;
}

/**
 * 按类目名或自由文本匹配模板：类目精确 > 别名包含 > 类目互含。
 * 输入为空或无命中回 null（调用方回落静态词表）。
 */
export async function findTemplateConfigByText(
  svc: Svc,
  text: string | null | undefined,
): Promise<AmmoTemplateConfig | null> {
  const t = String(text ?? "").trim();
  if (!t) return null;
  const { data: exact } = await svc
    .from("ammo_templates")
    .select(ROW_COLS)
    .eq("category", t)
    .eq("enabled", true)
    .limit(1);
  const exactRow = ((exact ?? [])[0] ?? null) as Record<string, unknown> | null;
  if (exactRow?.ammo_id) return loadByAmmoIdResolved(svc, String(exactRow.ammo_id));

  const { data: rows } = await svc
    .from("ammo_templates")
    .select(ROW_COLS)
    .eq("enabled", true)
    .limit(200);
  const candidates = (rows ?? []) as Array<Record<string, unknown>>;
  const byAlias = candidates.find((r) => {
    const aliases = Array.isArray(r.aliases) ? (r.aliases as string[]) : [];
    return aliases.some((a) => a && t.includes(a));
  });
  if (byAlias?.ammo_id) return loadByAmmoIdResolved(svc, String(byAlias.ammo_id));
  const byCategory = candidates.find((r) => {
    const cat = String(r.category ?? "");
    return cat && (t.includes(cat) || cat.includes(t));
  });
  if (byCategory?.ammo_id) return loadByAmmoIdResolved(svc, String(byCategory.ammo_id));
  return null;
}

export async function loadTemplateConfigByAmmoId(
  svc: Svc,
  ammoId: string,
): Promise<AmmoTemplateConfig | null> {
  if (!ammoId) return null;
  return loadByAmmoIdResolved(svc, ammoId);
}

/** template-store 同义归并用：按句子/类目提示在库内找可复用模板（含 merged 跳转）。 */
export async function findReusableTemplate(
  svc: Svc,
  sentence: string,
  categoryHint?: string,
): Promise<AmmoTemplateConfig | null> {
  return (
    (await findTemplateConfigByText(svc, categoryHint)) ??
    (await findTemplateConfigByText(svc, sentence))
  );
}
