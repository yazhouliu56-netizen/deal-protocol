import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}))

vi.mock("@/lib/api-auth", () => ({
  withAuth: (fn: (req: Request, user: { id: string }) => unknown) => fn,
}))

const mockSupabase = { from: vi.fn() }

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => mockSupabase,
}))

const { GET } = await import("./route")

const user = { id: "user-1" }

/** 通用可 await 链替身：每条 from() 调用按（表，次序）返回预置数据。 */
function setup(data: Record<string, unknown[][]>) {
  const counters: Record<string, number> = {}
  const mkChain = (rows: unknown[]) => {
    const c: Record<string, unknown> = {
      select: () => c,
      eq: () => c,
      in: () => c,
      or: () => c,
      gte: () => c,
      lt: () => c,
      order: () => c,
      limit: () => c,
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      single: async () => ({ data: rows[0] ?? null, error: null }),
      then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
        Promise.resolve({ data: rows, error: null }).then(res, rej),
    }
    return c
  }
  mockSupabase.from.mockImplementation((table: string) => {
    const idx = counters[table] ?? 0
    counters[table] = idx + 1
    return mkChain(data[table]?.[idx] ?? [])
  })
}

beforeEach(() => {
  mockSupabase.from.mockClear()
})

describe("finance/overview 13A 新口径（脱离 orders 老表）", () => {
  it("钱包缺行时可用余额为 0（不再回落老表估算）", async () => {
    setup({
      provider_wallets: [[]],
      contracts: [[], []],
      wallet_logs: [[], []],
      withdrawal_requests: [[], []],
      split_records: [[]],
    })
    const res = await GET(new Request("http://local"), user)
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.data?.availableBalance).toBe(0)
    expect(body.data?.totalEarned).toBe(0)
  })

  it("可提现=钱包余额；累计实得=入账流水合计；担保中=HELD 合同额合计", async () => {
    setup({
      provider_wallets: [[{ balance: 42 }]],
      contracts: [
        [{ id: "c1", amount: 100 }, { id: "c2", amount: 50 }],
        [{ id: "s1" }, { id: "s2" }, { id: "s3" }],
      ],
      wallet_logs: [[{ amount: 30 }, { amount: 12 }], []],
      withdrawal_requests: [[{ amount: 5 }], []],
      split_records: [[]],
    })
    const res = await GET(new Request("http://local"), user)
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.data?.availableBalance).toBe(42)
    expect(body.data?.totalEarned).toBe(42)
    expect(body.data?.inEscrowAmount).toBe(150)
    expect(body.data?.pendingWithdrawAmount).toBe(5)
    expect(body.data?.pendingWithdrawal).toBe(5)
    expect(body.data?.completedContractCount).toBe(3)
  })
})
