import type { PlatformConfig } from "./config"

/** 首月冷启动功能开关（platform_config JSONB 内 features 域，免迁移；缺省全关）。 */
export interface PlatformFeatures {
  /** 第三方合伙人入口 */
  partnersEntry: boolean
  /** 家庭安心会员入口（免费家庭空间 /workspace/family 常开不受影响） */
  membershipEntry: boolean
  /** 团队/1对多发单入口 */
  multiSeatScene: boolean
  /** 互助搭子发单入口 */
  buddyScene: boolean
  /** 发单时外显 A1/A2/B 专业模式切牌 */
  advancedQuoteModes: boolean
  /** 72h 助力独立外显入口 */
  boost72hEntry: boolean
  /** 绩效榜独立外显入口 */
  perfIncentiveEntry: boolean
}

export const PLATFORM_FEATURE_KEYS = [
  "partnersEntry",
  "membershipEntry",
  "multiSeatScene",
  "buddyScene",
  "advancedQuoteModes",
  "boost72hEntry",
  "perfIncentiveEntry",
] as const satisfies readonly (keyof PlatformFeatures)[]

export const PLATFORM_FEATURE_LABELS: Record<keyof PlatformFeatures, string> = {
  partnersEntry: "合作生态入口",
  membershipEntry: "安心护航会员入口",
  multiSeatScene: "1 对多发单入口",
  buddyScene: "互助搭子发单入口",
  advancedQuoteModes: "A1/A2/B 专业模式切牌",
  boost72hEntry: "72 小时助力入口",
  perfIncentiveEntry: "绩效榜入口",
}

export const DEFAULT_PLATFORM_FEATURES: PlatformFeatures = {
  partnersEntry: false,
  membershipEntry: false,
  multiSeatScene: false,
  buddyScene: false,
  advancedQuoteModes: false,
  boost72hEntry: false,
  perfIncentiveEntry: false,
}

/** E2E 夹具全开态（与 window.__otoE2E__ 同口径注入）。 */
export const ALL_PLATFORM_FEATURES_ON: PlatformFeatures = {
  partnersEntry: true,
  membershipEntry: true,
  multiSeatScene: true,
  buddyScene: true,
  advancedQuoteModes: true,
  boost72hEntry: true,
  perfIncentiveEntry: true,
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

/** 脱敏归一：仅保留已知开关键，非布尔值一律回落默认 false，未知键丢弃。 */
export function normalizePlatformFeatures(input: unknown): PlatformFeatures {
  const src = isPlainObject(input) ? input : {}
  const out = { ...DEFAULT_PLATFORM_FEATURES }
  for (const k of PLATFORM_FEATURE_KEYS) {
    if (typeof src[k] === "boolean") out[k] = src[k]
  }
  return out
}

/** 进程缓存 TTL（毫秒）：后台改开关最迟约 1 分钟全进程生效。 */
export const CONFIG_CACHE_TTL_MS = 45_000

export function isConfigCacheFresh(cachedAtMs: number, nowMs: number, ttlMs = CONFIG_CACHE_TTL_MS): boolean {
  return cachedAtMs > 0 && nowMs - cachedAtMs < ttlMs
}

function mergePlain(base: unknown, patch: unknown): unknown {
  if (patch === undefined) return base
  if (isPlainObject(base) && isPlainObject(patch)) {
    const out: Record<string, unknown> = { ...base }
    for (const k of Object.keys(patch)) out[k] = mergePlain(base[k], patch[k])
    return out
  }
  return patch
}

/**
 * 字段级安全合并：以库内最新配置为底座，patch 深合并普通对象、数组/标量整替，
 * 避免整对象 upsert 在并发保存时互相覆盖对方未改字段。
 */
export function mergePlatformConfig(base: PlatformConfig, patch: PlatformConfig): PlatformConfig {
  const merged = mergePlain(base, patch) as PlatformConfig
  return { ...merged, features: normalizePlatformFeatures(merged.features) }
}
