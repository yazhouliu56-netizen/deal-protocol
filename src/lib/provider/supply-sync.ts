import { getServiceClient } from "@/lib/supabase-client";
import { findTemplateConfigByText } from "@/lib/ammo/template-config";
import { capCoreSkillTags } from "@/base/safe/skills-audit";

/**
 * 批11 供给池同步（断链修复）：技能标签 → ammo 标准类目 → provider_categories upsert。
 * RPC match_providers_nearby 只查 provider_categories（类目等值 + is_online + 有坐标）；
 * 历史上技能只写 profiles.skills 从不建行，新服务方在推送里完全隐身——本助手是唯一同步点：
 * 保存技能/预审通过/证照审核通过/设置定位时调用，保留既有坐标与在线状态，无坐标先建行
 * （定位后回填），类目陈旧行删除（不再擅长的类目不再被推）。
 */

export interface SupplyExistingRow {
  category: string;
  is_online: boolean | null;
  current_location: string | null;
}

export interface SupplyRowPlan {
  category: string;
  skills: string[];
  isOnline: boolean;
  currentLocation: string | null;
}

export interface SupplyPlan {
  rows: SupplyRowPlan[];
  staleCategories: string[];
}

function normalizeSkills(raw: unknown): string[] {
  const arr = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : [];
  return capCoreSkillTags(arr.filter((s): s is string => typeof s === "string"));
}

/**
 * 纯规划：核心标签逐个映射标准类目（模板命中用模板类目名，未命中用标签本身——
 * 需求侧 category 与 RPC 等值匹配对齐），合并同类目标签，保留行坐标/在线态，列陈旧类目。
 */
export function planSupplyRows(
  tags: string[],
  categoryOf: (tag: string) => string,
  existing: SupplyExistingRow[],
  profile: { latitude?: number | null; longitude?: number | null; isOnline?: boolean | null },
): SupplyPlan {
  const byCategory = new Map<string, string[]>();
  for (const tag of capCoreSkillTags(tags)) {
    const cat = (categoryOf(tag) || tag).trim();
    if (!cat) continue;
    const list = byCategory.get(cat) ?? [];
    if (!list.includes(tag)) list.push(tag);
    byCategory.set(cat, list);
  }
  const existingByCat = new Map(existing.map((r) => [r.category, r]));
  const profileLocation =
    typeof profile.latitude === "number" && typeof profile.longitude === "number" &&
    Number.isFinite(profile.latitude) && Number.isFinite(profile.longitude)
      ? `POINT(${profile.longitude} ${profile.latitude})`
      : null;
  const rows = [...byCategory.entries()].map(([category, skills]) => {
    const prev = existingByCat.get(category);
    return {
      category,
      skills,
      // 第 5 批双在线统一：档案 is_online 有布尔值时以档案为准双向同步（true 可复活沉睡行，
      // false 立即下线）；档案无值才保留供给池既有态。SOS/投诉处置同步双写双表防此复活被误用。
      isOnline: typeof profile.isOnline === "boolean" ? profile.isOnline : prev?.is_online ?? true,
      currentLocation: profileLocation ?? prev?.current_location ?? null,
    };
  });
  const staleCategories = existing
    .map((r) => r.category)
    .filter((c) => !byCategory.has(c));
  return { rows, staleCategories };
}

export async function mapTagToCategory(tag: string): Promise<string> {
  try {
    const svc = getServiceClient();
    const tpl = await findTemplateConfigByText(svc, tag);
    return tpl?.category?.trim() ? tpl.category : tag;
  } catch {
    return tag;
  }
}

/** 同步当前用户供给池行（best-effort：失败只记日志不阻断主流程，行缺席时大厅手动浏览仍可用）。 */
export async function syncProviderCategoriesForUser(userId: string): Promise<{ synced: number; categories: string[] }> {
  try {
    const svc = getServiceClient();
    const { data: profile } = await svc
      .from("profiles")
      .select("skills, latitude, longitude, is_online")
      .eq("id", userId)
      .maybeSingle();
    const p = (profile ?? {}) as { skills?: unknown; latitude?: number | null; longitude?: number | null; is_online?: boolean | null };
    const tags = normalizeSkills(p.skills);
    const categoryByTag = new Map<string, string>();
    for (const tag of tags) categoryByTag.set(tag, await mapTagToCategory(tag));

    const { data: existingRows } = await svc
      .from("provider_categories")
      .select("category, is_online, current_location")
      .eq("user_id", userId);
    const existing = (existingRows ?? []) as SupplyExistingRow[];

    const plan = planSupplyRows(tags, (t) => categoryByTag.get(t) ?? t, existing, {
      latitude: typeof p.latitude === "number" ? p.latitude : null,
      longitude: typeof p.longitude === "number" ? p.longitude : null,
      isOnline: typeof p.is_online === "boolean" ? p.is_online : null,
    });

    if (plan.rows.length > 0) {
      const { error } = await svc.from("provider_categories").upsert(
        plan.rows.map((r) => ({
          user_id: userId,
          category: r.category,
          skills: r.skills,
          is_online: r.isOnline,
          current_location: r.currentLocation,
        })),
        { onConflict: "user_id,category" },
      );
      if (error) throw error;
    }
    if (plan.staleCategories.length > 0) {
      await svc
        .from("provider_categories")
        .delete()
        .eq("user_id", userId)
        .in("category", plan.staleCategories)
        .then(() => {}, () => {});
    }
    return { synced: plan.rows.length, categories: plan.rows.map((r) => r.category) };
  } catch (e) {
    console.warn("[supply-sync] failed:", e instanceof Error ? e.message : String(e));
    return { synced: 0, categories: [] };
  }
}

/** 定位写入后把坐标回填到供给池全部行（无行时借同步助手按技能建行）。 */
export async function backfillSupplyLocation(userId: string, lat: number, lng: number): Promise<void> {
  try {
    const svc = getServiceClient();
    const { data: rows } = await svc
      .from("provider_categories")
      .select("category")
      .eq("user_id", userId)
      .limit(1);
    if (rows && (rows as unknown[]).length > 0) {
      await svc
        .from("provider_categories")
        .update({ current_location: `POINT(${lng} ${lat})` })
        .eq("user_id", userId)
        .then(() => {}, () => {});
    } else {
      await syncProviderCategoriesForUser(userId);
    }
  } catch {
    /* 定位主写已落 profiles，供给池回填失败不阻断 */
  }
}
