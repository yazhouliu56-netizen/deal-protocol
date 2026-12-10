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
