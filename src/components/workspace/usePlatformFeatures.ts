import { useEffect, useState } from "react"
import { ALL_PLATFORM_FEATURES_ON, DEFAULT_PLATFORM_FEATURES, normalizePlatformFeatures, type PlatformFeatures } from "@/lib/platform/features"

/** E2E 夹具识别（仿 __otoE2E__ 先例）：脚本在 context 注入期置位，测试内默认全开。 */
export function getE2eFeaturesOverride(): PlatformFeatures | null {
  try {
    const w = (globalThis as { window?: { __otoE2E__?: boolean; __otoE2E_FEATURES__?: boolean } }).window
    if (w?.__otoE2E__ === true || w?.__otoE2E_FEATURES__ === true) return { ...ALL_PLATFORM_FEATURES_ON }
  } catch { /* 非浏览器环境按默认关 */ }
  return null
}

/** 解析任意下发载荷：E2E 覆盖优先，其次归一化（缺失/非法回落默认全关）。 */
export function resolvePlatformFeatures(input: unknown): PlatformFeatures {
  return getE2eFeaturesOverride() ?? normalizePlatformFeatures(input)
}

let cachedFeatures: PlatformFeatures | null = null
let inflightFeatures: Promise<PlatformFeatures> | null = null

function loadPlatformFeatures(): Promise<PlatformFeatures> {
  const override = getE2eFeaturesOverride()
  if (override) return Promise.resolve(override)
  if (cachedFeatures) return Promise.resolve(cachedFeatures)
  inflightFeatures ??= (async () => {
    try {
      const res = await fetch("/api/platform/features", { cache: "no-store" })
      const j = res.ok ? await res.json().catch(() => null) : null
      cachedFeatures = resolvePlatformFeatures((j as { features?: unknown } | null)?.features)
    } catch {
      cachedFeatures = { ...DEFAULT_PLATFORM_FEATURES }
    } finally {
      inflightFeatures = null
    }
    return cachedFeatures
  })()
  return inflightFeatures
}

/**
 * 平台功能开关 Hook：首帧恒默认全关（与 SSR 一致），挂载后 E2E 全开/公开接口归一。
 * 模块级缓存保证多组件只发一次请求；直达路由不封禁，仅控制入口外显。
 */
export function usePlatformFeatures(): PlatformFeatures {
  const [features, setFeatures] = useState<PlatformFeatures>({ ...DEFAULT_PLATFORM_FEATURES })
  useEffect(() => {
    let alive = true
    void loadPlatformFeatures().then((f) => { if (alive) setFeatures(f) })
    return () => { alive = false }
  }, [])
  return features
}
