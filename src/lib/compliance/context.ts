import { getServiceClient } from "@/lib/supabase-client";
import type { ComplianceContext, CompliancePolicy } from "@/base/safe/content-compliance";

/**
 * 模块10 合规上下文服务端加载器（真读库）：
 * - 从 compliance_profiles 读当前地区（默认 CN）三档策略，并带启用中的白名单条目合并注入判定上下文；
 * - 30 秒进程内短缓存（管理员改策略后最迟 30 秒全站生效；读取失败回落存量默认 warn/warn/true，零行为漂移）；
 * - 所有服务端写文本入口统一经此加载，杜绝"只存不读"。
 */

const CACHE_MS = 30_000;
let cache: { at: number; region: string; ctx: ComplianceContext } | null = null;

const DEFAULT_CTX: ComplianceContext = {
  attirePolicy: "warn",
  agePolicy: "warn",
  hardBlockEnabled: true,
  whitelist: [],
};

function asPolicy(v: unknown): CompliancePolicy | undefined {
  return v === "allow" || v === "warn" || v === "block" ? v : undefined;
}

export async function loadComplianceContext(region = "CN"): Promise<ComplianceContext> {
  const now = Date.now();
  if (cache && cache.region === region && now - cache.at < CACHE_MS) return cache.ctx;
  try {
    const svc = getServiceClient();
    const [{ data: profile }, { data: wl }] = await Promise.all([
      svc
        .from("compliance_profiles")
        .select("attire_policy, age_policy, hard_block_enabled")
        .eq("region_code", region)
        .maybeSingle(),
      svc
        .from("compliance_whitelist")
        .select("pattern, scene")
        .eq("enabled", true)
        .limit(300),
    ]);
    const p = (profile ?? null) as {
      attire_policy?: string | null; age_policy?: string | null; hard_block_enabled?: boolean | null;
    } | null;
    const ctx: ComplianceContext = {
      region,
      attirePolicy: asPolicy(p?.attire_policy) ?? DEFAULT_CTX.attirePolicy,
      agePolicy: asPolicy(p?.age_policy) ?? DEFAULT_CTX.agePolicy,
      hardBlockEnabled: typeof p?.hard_block_enabled === "boolean" ? p.hard_block_enabled : true,
      whitelist: ((wl ?? []) as Array<{ pattern?: string; scene?: string }>).map((w) => ({
        pattern: String(w.pattern ?? ""),
        scene: w.scene ?? undefined,
      })),
    };
    cache = { at: now, region, ctx };
    return ctx;
  } catch {
    return { ...DEFAULT_CTX, region };
  }
}

/** 管理员改策略/加白后可主动失效（同进程立即生效；跨进程靠 30s TTL）。 */
export function bustComplianceContextCache(): void {
  cache = null;
}
