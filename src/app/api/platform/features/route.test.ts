import { describe, expect, it, vi } from "vitest"
import { ALL_PLATFORM_FEATURES_ON, PLATFORM_FEATURE_KEYS } from "@/lib/platform/features"

vi.mock("@/lib/platform/get-platform-features", () => ({
  getPlatformFeatures: async () => ({ ...ALL_PLATFORM_FEATURES_ON }),
}))

import { GET } from "./route"

describe("GET /api/platform/features 公开只读脱敏", () => {
  it("仅返回 features 开关对象与短缓存头，零后台机密字段", async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toContain("max-age=30")
    const body = await res.json()
    expect(Object.keys(body)).toEqual(["features"])
    expect(body.fees).toBeUndefined()
    expect(body.credit).toBeUndefined()
    expect(Object.keys(body.features).sort()).toEqual([...PLATFORM_FEATURE_KEYS].sort())
    expect(body.features).toEqual(ALL_PLATFORM_FEATURES_ON)
  })
})
