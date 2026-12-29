import { afterEach, describe, expect, it } from "vitest"
import { ALL_PLATFORM_FEATURES_ON, DEFAULT_PLATFORM_FEATURES } from "@/lib/platform/features"
import { getE2eFeaturesOverride, resolvePlatformFeatures } from "./usePlatformFeatures"

afterEach(() => {
  delete (globalThis as { window?: unknown }).window
})

describe("客户端 features 解析与 E2E 全开夹具", () => {
  it("无夹具时按归一化结果（非法回落全关）", () => {
    expect(getE2eFeaturesOverride()).toBeNull()
    expect(resolvePlatformFeatures({ partnersEntry: true, nope: 1 })).toEqual({
      ...DEFAULT_PLATFORM_FEATURES,
      partnersEntry: true,
    })
    expect(resolvePlatformFeatures(undefined)).toEqual(DEFAULT_PLATFORM_FEATURES)
  })

  it("__otoE2E__ 置位时全开（菜单收敛在自动化下放行）", () => {
    ;(globalThis as { window?: unknown }).window = { __otoE2E__: true }
    expect(getE2eFeaturesOverride()).toEqual(ALL_PLATFORM_FEATURES_ON)
    expect(resolvePlatformFeatures(undefined)).toEqual(ALL_PLATFORM_FEATURES_ON)
  })

  it("__otoE2E_FEATURES__ 置位时同样全开", () => {
    ;(globalThis as { window?: unknown }).window = { __otoE2E_FEATURES__: true }
    expect(resolvePlatformFeatures(null)).toEqual(ALL_PLATFORM_FEATURES_ON)
  })
})
