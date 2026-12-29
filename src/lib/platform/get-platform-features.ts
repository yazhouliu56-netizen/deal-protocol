import { getConfig } from "./config"
import { ALL_PLATFORM_FEATURES_ON, DEFAULT_PLATFORM_FEATURES, normalizePlatformFeatures, type PlatformFeatures } from "./features"

/** 服务端 E2E 全开夹具：环境变量与浏览器 __otoE2E__ 同口径（仅测试环境设置）。 */
export function isServerE2eFeaturesOverride(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.OTO_E2E_FEATURES_ALL === "1"
}

/** 服务端轻量读取助手：仅返回脱敏 features，读失败回落默认全关（绝不抛给公开接口）。 */
export async function getPlatformFeatures(): Promise<PlatformFeatures> {
  if (isServerE2eFeaturesOverride()) return { ...ALL_PLATFORM_FEATURES_ON }
  try {
    const config = await getConfig()
    return normalizePlatformFeatures(config.features)
  } catch {
    return { ...DEFAULT_PLATFORM_FEATURES }
  }
}
