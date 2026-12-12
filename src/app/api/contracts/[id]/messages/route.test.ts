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
  withAuth: (fn: (req: Request, user: { id: string }, ...a: unknown[]) => unknown) => fn,
}))

vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: () => ({ allowed: true, resetAt: Date.now() + 1000 }),
  rateLimitResponse: () => ({ status: 429, json: async () => ({}) }),
}))

const mockSupabase = { from: vi.fn() }

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => mockSupabase,
}))

const { GET, POST } = await import("./route")

/** 通用 thenable 链替身：按表次序返回预置行，insert 记录。 */
function setup(opts: {
  contract: { customer_id: string; provider_id: string } | null
  messages?: Array<Record<string, unknown>>
}) {
  const inserted: Array<{ table: string; row: Record<string, unknown> }> = []
  const chain = (rows: unknown[]) => {
    const c: Record<string, unknown> = {
      select: () => c,
      eq: () => c,
      neq: () => c,
      in: () => c,
      gt: () => c,
      order: () => c,
      limit: () => c,
      is: () => Promise.resolve({ data: rows, count: 0, error: null }),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      single: async () => ({ data: rows[0] ?? null, error: null }),
      then: (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
        Promise.resolve({ data: rows, count: rows.length, error: null }).then(res, rej),
    }
    return c
  }
  mockSupabase.from.mockImplementation((table: string) => {
    if (table === "contracts") return chain(opts.contract ? [{ id: "ct1", ...opts.contract }] : [])
    if (table === "contract_messages") {
      const c = chain(opts.messages ?? [])
      c.insert = (row: Record<string, unknown>) => {
        inserted.push({ table, row })
        const saved = { id: "m1", created_at: new Date().toISOString(), ...row }
        return {
          select: () => ({ single: async () => ({ data: saved, error: null }) }),
          then: (res: (v: unknown) => void) => res({ error: null }),
        }
      }
      c.update = () => chain([])
      return c
    }
    if (table === "notifications") {
      return { insert: () => ({ then: (res: (v: unknown) => void) => res({ error: null }) }) }
    }
    if (table === "profiles") return chain([])
    return chain([])
  })
  return { inserted }
}

const params = (id: string) => [{ params: Promise.resolve({ id }) }]
const cust = { id: "cust1" }
const prov = { id: "prov1" }
const rando = { id: "rando1" }

beforeEach(() => {
  mockSupabase.from.mockClear()
})

describe("contract IM 接口（13B）", () => {
  it("非当事方 GET → 403", async () => {
    setup({ contract: { customer_id: "cust1", provider_id: "prov1" } })
    const res = await GET(new Request("http://local/api/contracts/ct1/messages"), rando, ...params("ct1"))
    expect(res.status).toBe(403)
  })

  it("当事方 GET ?after= 增量拉取并返回未读数", async () => {
    const msgs = [
      { id: "m1", sender_id: "cust1", sender_role: "customer", msg_type: "text", content: "你好", created_at: "2026-12-13T01:00:00Z", read_by_provider_at: null },
    ]
    setup({ contract: { customer_id: "cust1", provider_id: "prov1" }, messages: msgs })
    const res = await GET(new Request("http://local/api/contracts/ct1/messages?after=2026-12-13T00:00:00Z"), prov, ...params("ct1"))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.messages).toHaveLength(1)
    expect(body.unreadCount).toBe(0) // count 替身返回 0（精确计数由 DB 侧 head 查询）
  })

  it("违法红线文本 POST → 400 不落库", async () => {
    const { inserted } = setup({ contract: { customer_id: "cust1", provider_id: "prov1" } })
    const req = new Request("http://local/api/contracts/ct1/messages", {
      method: "POST",
      body: JSON.stringify({ msgType: "text", content: "提供上门性服务陪睡" }),
    })
    const res = await POST(req, cust, ...params("ct1"))
    expect(res.status).toBe(400)
    expect(inserted.filter((i) => i.table === "contract_messages")).toHaveLength(0)
  })

  it("防逃单话术不阻断：落库打标并回温柔提示", async () => {
    const { inserted } = setup({ contract: { customer_id: "cust1", provider_id: "prov1" } })
    const req = new Request("http://local/api/contracts/ct1/messages", {
      method: "POST",
      body: JSON.stringify({ msgType: "text", content: "加微信私转吧，省手续费" }),
    })
    const res = await POST(req, cust, ...params("ct1"))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.antiBypass?.flagged).toBe(true)
    const row = inserted.find((i) => i.table === "contract_messages")?.row
    expect(row?.compliance_flag).toBe("anti_bypass")
  })

  it("正常留电话见面沟通不打标", async () => {
    setup({ contract: { customer_id: "cust1", provider_id: "prov1" } })
    const req = new Request("http://local/api/contracts/ct1/messages", {
      method: "POST",
      body: JSON.stringify({ msgType: "text", content: "我电话13800138000，到了打给我，门牌号在合同里" }),
    })
    const res = await POST(req, cust, ...params("ct1"))
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.antiBypass).toBeNull()
  })

  it("图片消息计算真实 SHA-256 摘要", async () => {
    const { inserted } = setup({ contract: { customer_id: "cust1", provider_id: "prov1" } })
    const dataUrl = "data:image/jpeg;base64,/9j/fake"
    const req = new Request("http://local/api/contracts/ct1/messages", {
      method: "POST",
      body: JSON.stringify({ msgType: "image", imageDataUrl: dataUrl, content: "" }),
    })
    const res = await POST(req, prov, ...params("ct1"))
    expect(res.status).toBe(201)
    const row = inserted.find((i) => i.table === "contract_messages")?.row
    const meta = row?.attachment_meta as { sha256?: string } | null
    expect(meta?.sha256).toMatch(/^[0-9a-f]{64}$/)
  })
})
