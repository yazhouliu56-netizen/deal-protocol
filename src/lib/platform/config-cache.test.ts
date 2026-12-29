import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DEFAULT_PLATFORM_FEATURES } from "./features"
import type { PlatformConfig } from "./config"

const db = vi.hoisted(() => ({
  row: null as { config: unknown } | null,
  selectCount: 0,
  insertCount: 0,
  upserted: null as PlatformConfig | null,
}))

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          single: async () => {
            db.selectCount += 1
            return db.row ? { data: db.row, error: null } : { data: null, error: new Error("no row") }
          },
        }),
      }),
      insert: async (row: { config: PlatformConfig }) => {
        db.insertCount += 1
        db.row = { config: row.config }
        return { error: null }
      },
      upsert: async (row: { config: PlatformConfig }) => {
        db.upserted = row.config
        db.row = { config: row.config }
        return { error: null }
      },
    }),
  }),
}))

function sampleConfig(mutate?: (c: PlatformConfig) => void): PlatformConfig {
  const c = {
    fees: { commissionRate: 0.07 },
    credit: { levels: [{ minScore: 0, label: "新手", benefits: [] }] },
    rules: { cancelThreshold: 3, cancelPenaltyCount: 5, cancelPenaltyCredit: 100, cancelPenaltyDays: 7 },
    insurance: { ratePerOrder: 0.01, poolAllocation: { warranty: 0.4, customer: 0.3, provider: 0.2, sos: 0.1 } },
    features: { ...DEFAULT_PLATFORM_FEATURES, partnersEntry: true },
  } as unknown as PlatformConfig
  mutate?.(c)
  return c
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-12-29T00:00:00Z"))
  db.row = { config: sampleConfig() }
  db.selectCount = 0
  db.insertCount = 0
  db.upserted = null
})

afterEach(() => {
  vi.useRealTimers()
})

describe("config 进程缓存 TTL 与并发去重", () => {
  it("TTL 内复用缓存、到期回源、并发读只回源一次", async () => {
    const { getConfig } = await import("./config")
    const [a, b] = await Promise.all([getConfig(), getConfig()])
    expect(a).toBe(b)
    expect(db.selectCount).toBe(1)
    await getConfig()
    expect(db.selectCount).toBe(1)
    vi.setSystemTime(Date.now() + 46_000)
    await getConfig()
    expect(db.selectCount).toBe(2)
  })

  it("旧行缺 features 时归一补齐默认全关（不炸）", async () => {
    const legacy = sampleConfig()
    delete (legacy as Partial<PlatformConfig>).features
    db.row = { config: legacy }
    const { getConfig } = await import("./config")
    const cfg = await getConfig()
    expect(cfg.features).toEqual(DEFAULT_PLATFORM_FEATURES)
  })

  it("updateConfig 基于最新行字段级合并后再写回", async () => {
    const { updateConfig } = await import("./config")
    const patch = sampleConfig((c) => { c.fees.commissionRate = 0.09 })
    delete (patch as Partial<PlatformConfig>).features
    await updateConfig(patch)
    expect(db.upserted?.fees.commissionRate).toBe(0.09)
    expect(db.upserted?.features.partnersEntry).toBe(true)
    expect(db.upserted?.credit.levels).toHaveLength(1)
  })
})
