/**
 * 行业模板持久化（3A Task3）：动态装配的弹药配置落 ammo_templates 表。
 *
 * - persistAmmoTemplate(config)：量产成功后把 IHolographicAmmoConfig 按 ammo_id
 *   upsert（幂等）；失败 best-effort 返回 false（内存池已注册，业务不中断）。
 * - loadAmmoTemplate(ammoId)：跃迁解析在内存注册表未命中时回查库表，
 *   命中则经 registerDynamicAmmo 重新装配入池并返回装配产物。
 * 服务端模块（service_role 写读），浏览器不得直引。
 */
import { getServiceClient } from "../lib/supabase-client.ts";
import { registerDynamicAmmo } from "./factory.ts";
import type {
  IAmmoDefinition,
  IHolographicAmmoConfig,
} from "../types/ammo-schema.ts";
import { findReusableTemplate, type AmmoTemplateConfig } from "../lib/ammo/template-config.ts";

export { findReusableTemplate };
export type { AmmoTemplateConfig };

/** 模块9 由弹药配置派生结构化定价配置（生成落库时写入，后续后台可改）。 */
function derivePricingConfig(config: IHolographicAmmoConfig): Record<string, unknown> {
  const pm = (config.pricingModel ?? {}) as { kind?: string; amountYuan?: number; rateYuan?: number; minHours?: number; perSeatYuan?: number; minSeats?: number };
  const r5 = (n: number) => Math.round(n);
  if (pm.kind === "HOURLY" && pm.rateYuan) {
    const base = pm.rateYuan * (pm.minHours ?? 1);
    return { minYuan: base, maxYuan: base * 2, recYuan: r5(base * 1.5), floorYuan: r5(pm.rateYuan * 0.5), unitMinutes: 60, kind: "HOURLY" };
  }
  if (pm.kind === "PER_SEAT" && pm.perSeatYuan) {
    const base = pm.perSeatYuan * (pm.minSeats ?? 1);
    return { minYuan: base, maxYuan: base * 3, recYuan: base * 2, floorYuan: r5(base * 0.5), kind: "PER_SEAT" };
  }
  const amt = pm.amountYuan ?? config.minFloorPrice ? Number(pm.amountYuan ?? 0) : 0;
  if (amt > 0) {
    return { minYuan: r5(amt * 0.8), maxYuan: r5(amt * 1.3), recYuan: amt, floorYuan: r5(amt * 0.5), kind: "FIXED" };
  }
  return {};
}

function deriveValueType(category: string): string {
  if (/按摩|推拿|理疗|陪伴|约会|组局|社交/.test(category)) return "experiential";
  if (/看护|陪诊|照护/.test(category)) return "hybrid";
  return "functional";
}

export async function persistAmmoTemplate(
  config: IHolographicAmmoConfig,
): Promise<boolean> {
  try {
    const { error } = await getServiceClient()
      .from("ammo_templates")
      .upsert(
        {
          ammo_id: config.ammoId,
          category: config.category,
          version: config.version ?? "1.0.0",
          definition: config,
          source: "dynamic",
          enabled: true,
          // 模块9：新类目一律 trial 试运行入库；结构化定价/别名由配置派生（后台可再改）
          value_type: deriveValueType(config.category),
          pricing_config: derivePricingConfig(config),
          guide_questions: [],
          aliases: (config as { aliases?: string[] }).aliases ?? [config.category],
          lifecycle_status: "trial",
          updated_at: new Date().toISOString(),
        },
        { onConflict: "ammo_id" },
      );
    return !error;
  } catch {
    return false;
  }
}

export async function loadAmmoTemplate(
  ammoId: string,
): Promise<IAmmoDefinition | null> {
  if (!ammoId) return null;
  try {
    const { data } = await getServiceClient()
      .from("ammo_templates")
      .select("definition")
      .eq("ammo_id", ammoId)
      .eq("enabled", true)
      .maybeSingle();
    const def = (data as { definition?: IHolographicAmmoConfig } | null)?.definition;
    if (!def?.ammoId) return null;
    const reg = registerDynamicAmmo(def);
    return reg.ok ? reg.ammo : null;
  } catch {
    return null;
  }
}
