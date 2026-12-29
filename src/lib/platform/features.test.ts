import { describe, expect, it } from "vitest"
import { getDefaultConfig } from "./config"
import {
  ALL_PLATFORM_FEATURES_ON,
  DEFAULT_PLATFORM_FEATURES,
  PLATFORM_FEATURE_KEYS,
  isConfigCacheFresh,
  mergePlatformConfig,
  normalizePlatformFeatures,
} from "./features"
import { isServerE2eFeaturesOverride } from "./get-platform-features"

describe("features 脱敏归一", () => {
  it("缺失/非法输入回落默认全关", () => {
    expect(normalizePlatformFeatures(undefined)).toEqual(DEFAULT_PLATFORM_FEATURES)
    expect(normalizePlatformFeatures(null)).toEqual(DEFAULT_PLATFORM_FEATURES)
    expect(normalizePlatformFeatures("x")).toEqual(DEFAULT_PLATFORM_FEATURES)
    expect(normalizePlatformFeatures({ partnersEntry: true, membershipEntry: "yes" })).toEqual({
      ...DEFAULT_PLATFORM_FEATURES,
      partnersEntry: true,
    })
  })

  it("未知键丢弃、已知键全开可表达", () => {
    const out = normalizePlatformFeatures({ ...ALL_PLATFORM_FEATURES_ON, evilSecret: true })
    expect(out).toEqual(ALL_PLATFORM_FEATURES_ON)
    expect(Object.keys(out).sort()).toEqual([...PLATFORM_FEATURE_KEYS].sort())
    expect("evilSecret" in out).toBe(false)
  })

  it("默认配置 features 与默认开关一致（免迁移旧行靠归一补齐）", () => {
    expect(getDefaultConfig().features).toEqual(DEFAULT_PLATFORM_FEATURES)
  })
})

describe("字段级安全合并", () => {
  it("patch 未给的域/嵌套键保留最新值，给出的覆盖", () => {
    const base = getDefaultConfig()
    base.fees.commissionRate = 0.07
    base.features = { ...DEFAULT_PLATFORM_FEATURES, partnersEntry: true }
    const patch = getDefaultConfig()
    patch.fees.commissionRate = 0.09
    patch.fees.commissionPolicy = { ...patch.fees.commissionPolicy!, onlineRate: 0.06 }
    delete (patch as Partial<typeof patch>).features
    const merged = mergePlatformConfig(base, patch as typeof patch)
    expect(merged.fees.commissionRate).toBe(0.09)
    expect(merged.fees.commissionPolicy?.onlineRate).toBe(0.06)
    expect(merged.fees.commissionPolicy?.directRate).toBe(base.fees.commissionPolicy?.directRate)
    expect(merged.features.partnersEntry).toBe(true)
  })
})

describe("缓存 TTL 新鲜度", () => {
  it("45s 内新鲜、到期失效、零时间戳永不新鲜", () => {
    const now = 1_000_000
    expect(isConfigCacheFresh(now - 44_999, now)).toBe(true)
    expect(isConfigCacheFresh(now - 45_000, now)).toBe(false)
    expect(isConfigCacheFresh(0, now)).toBe(false)
  })
})

describe("服务端 E2E 全开夹具", () => {
  it("仅 OTO_E2E_FEATURES_ALL=1 时覆盖", () => {
    expect(isServerE2eFeaturesOverride({ OTO_E2E_FEATURES_ALL: "1" } as unknown as NodeJS.ProcessEnv)).toBe(true)
    expect(isServerE2eFeaturesOverride({} as unknown as NodeJS.ProcessEnv)).toBe(false)
    expect(isServerE2eFeaturesOverride({ OTO_E2E_FEATURES_ALL: "0" } as unknown as NodeJS.ProcessEnv)).toBe(false)
  })
})
