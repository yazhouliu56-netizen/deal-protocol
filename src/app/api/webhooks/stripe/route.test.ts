import { describe, it, expect, vi, beforeEach } from "vitest"
const mockConstructEvent = vi.fn()
const mockRetrievePaymentIntent = vi.fn()

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      status: init?.status ?? 200,
      json: async () => body,
    }),
  },
}))

vi.mock("stripe", () => ({
  default: vi.fn(() => ({
    webhooks: { constructEvent: mockConstructEvent },
    paymentIntents: { retrieve: mockRetrievePaymentIntent },
  })),
}))

const mockSupabase = { from: vi.fn() }

vi.mock("@/lib/supabase-client", () => ({
  getServiceClient: () => mockSupabase,
}))

vi.mock("@/lib/contract/events", () => ({
  addContractEvent: vi.fn(),
}))

vi.mock("@/lib/event-bus", () => ({
  emitEvent: vi.fn(),
}))

const { POST } = await import("./route")

const existingPayment: { provider_payment_id: string } | null = null

function setupMockContract(contract: Record<string, unknown> | null) {
  const singleFn = vi.fn().mockResolvedValue({ data: contract, error: contract ? null : new Error("not found") })
  const eqFn = vi.fn().mockReturnValue({ single: singleFn, maybeSingle: singleFn })
  const selectFn = vi.fn().mockReturnValue({ eq: eqFn })
  const insertFn = vi.fn().mockResolvedValue({ error: null })
  // 模块4 CAS 链替身：update().eq().in().select() → 推进成功（payments 待支付行更新走 select 空数组回落插入）
  const casChain: Record<string, unknown> = {}
  casChain.eq = vi.fn().mockReturnValue(casChain)
  casChain.in = vi.fn().mockReturnValue(casChain)
  casChain.select = vi.fn().mockResolvedValue({ data: [{ id: "x1" }], error: null })
  casChain.then = (res: (v: unknown) => void, rej?: (e: unknown) => void) =>
    Promise.resolve({ data: [{ id: "x1" }], error: null }).then(res, rej)
  const updateFn = vi.fn().mockReturnValue(casChain)

  const maybeSingleFn = vi.fn().mockResolvedValue({ data: existingPayment, error: null })
  const eqPaymentsFn = vi.fn().mockReturnValue({ maybeSingle: maybeSingleFn })
  const selectPaymentsFn = vi.fn().mockReturnValue({ eq: eqPaymentsFn })

  const rpcFn = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    if (fn !== "confirm_addendum_paid_once") return { data: null, error: { code: "PGRST202", message: "not found" } }
    return { data: { confirmed: true, already_confirmed: false, reason: "ok", contract_id: args.p_addendum_id ? "c-add" : null, total_cents: 20000, new_contract_amount_cents: 30000 }, error: null }
  })
  ;(mockSupabase as unknown as { rpc: unknown }).rpc = rpcFn

  mockSupabase.from.mockImplementation((table: string) => {
    if (table === "contracts") return { select: selectFn, update: updateFn }
    if (table === "payments") return { select: selectPaymentsFn, insert: insertFn, update: updateFn }
    if (table === "notifications" || table === "contract_events") return { insert: insertFn }
    return { select: vi.fn(), update: vi.fn(), insert: insertFn }
  })

  return { updateFn, insertFn, rpcFn }
}

beforeEach(() => {
  vi.clearAllMocks()
  process.env.STRIPE_SECRET_KEY = "test_sk_value"
  process.env.STRIPE_WEBHOOK_SECRET = "test_whsec_value"
})

describe("POST /api/webhooks/stripe", () => {
  describe("signature verification", () => {
    it("returns 400 when stripe-signature header is missing", async () => {
      const req = new Request("https://example.com/api/webhooks/stripe", {
        method: "POST",
        body: JSON.stringify({}),
      })
      const resp = await POST(req)
      const body = await resp.json()
      expect(resp.status).toBe(400)
      expect(body.error).toContain("Missing stripe-signature")
    })

    it("returns 400 when signature verification fails", async () => {
      mockConstructEvent.mockImplementation(() => { throw new Error("bad signature") })
      const req = new Request("https://example.com/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "invalid" },
        body: JSON.stringify({}),
      })
      const resp = await POST(req)
      const body = await resp.json()
      expect(resp.status).toBe(400)
      expect(body.error).toContain("Signature verification failed")
    })
  })

  describe("payment_intent.succeeded", () => {
    it("updates contract fund_status to HELD", async () => {
      mockConstructEvent.mockReturnValue({
        type: "payment_intent.succeeded",
        data: { object: { id: "pi_test_123", amount: 50000, metadata: { contractId: "c1" } } },
      })
      const { updateFn } = setupMockContract({ id: "c1", fund_status: "PENDING", customer_id: "u1", provider_id: "u2" })
      const req = new Request("https://example.com/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "valid" },
        body: JSON.stringify({}),
      })
      const resp = await POST(req)
      expect(resp.status).toBe(200)
      const heldUpdates = updateFn.mock.calls.filter(
(c: unknown[]) => (c[0] as Record<string, string>)?.fund_status === "HELD")
      expect(heldUpdates.length).toBe(1)
    })

    it("skips when contract already HELD (idempotency)", async () => {
      mockConstructEvent.mockReturnValue({
        type: "payment_intent.succeeded",
        data: { object: { id: "pi_test_456", amount: 30000, metadata: { contractId: "c2" } } },
      })
      const { updateFn } = setupMockContract({ id: "c2", fund_status: "HELD", customer_id: "u1", provider_id: "u2" })
      const req = new Request("https://example.com/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "valid" },
        body: JSON.stringify({}),
      })
      const resp = await POST(req)
      expect(resp.status).toBe(200)
      const heldUpdates = updateFn.mock.calls.filter(
(c: unknown[]) => (c[0] as Record<string, string>)?.fund_status === "HELD")
      expect(heldUpdates.length).toBe(0)
    })

    it("第2B增项：metadata.addendum_id 分流统一确认（HELD合同不走主CAS、金额200）", async () => {
      mockConstructEvent.mockReturnValue({
        type: "payment_intent.succeeded",
        data: { object: { id: "pi_add_1", amount: 20000, metadata: { contractId: "c-add", addendum_id: "ad-1" } } },
      })
      const { updateFn, rpcFn } = setupMockContract({ id: "c-add", fund_status: "HELD", customer_id: "u1", provider_id: "u2", amount: 100 })
      const req = new Request("https://example.com/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "valid" },
        body: JSON.stringify({}),
      })
      const resp = await POST(req)
      expect(resp.status).toBe(200)
      expect(rpcFn).toHaveBeenCalledWith("confirm_addendum_paid_once", expect.objectContaining({
        p_addendum_id: "ad-1", p_channel: "stripe", p_paid_cents: 20000, p_provider_payment_id: "pi_add_1",
      }))
      const heldUpdates = updateFn.mock.calls.filter(
        (c: unknown[]) => (c[0] as Record<string, string>)?.fund_status === "HELD")
      expect(heldUpdates.length).toBe(0)
    })

    it("skips when contractId missing from metadata", async () => {
      mockConstructEvent.mockReturnValue({
        type: "payment_intent.succeeded",
        data: { object: { id: "pi_test_noid", amount: 10000, metadata: {} } },
      })
      const { updateFn } = setupMockContract(null)
      const req = new Request("https://example.com/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "valid" },
        body: JSON.stringify({}),
      })
      const resp = await POST(req)
      expect(resp.status).toBe(200)
      const heldUpdates = updateFn.mock.calls.filter(
(c: unknown[]) => (c[0] as Record<string, string>)?.fund_status === "HELD")
      expect(heldUpdates.length).toBe(0)
    })
  })

  describe("checkout.session.completed", () => {
    it("silently acknowledges checkout.session.completed (falls through to payment_intent.succeeded)", async () => {
      mockConstructEvent.mockReturnValue({
        type: "checkout.session.completed",
        data: { object: { id: "cs_test_789", payment_intent: "pi_checkout_1", metadata: { contractId: "c3" } } },
      })
      const { updateFn } = setupMockContract({ id: "c3", fund_status: "PENDING", customer_id: "u1", provider_id: "u2" })
      const req = new Request("https://example.com/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "valid" },
        body: JSON.stringify({}),
      })
      const resp = await POST(req)
      expect(resp.status).toBe(200)
      expect(mockRetrievePaymentIntent).not.toHaveBeenCalled()
      const heldUpdates = updateFn.mock.calls.filter(
(c: unknown[]) => (c[0] as Record<string, string>)?.fund_status === "HELD")
      expect(heldUpdates.length).toBe(0)
    })
  })

  describe("payment_intent.payment_failed", () => {
    it("handles payment failure gracefully", async () => {
      mockConstructEvent.mockReturnValue({
        type: "payment_intent.payment_failed",
        data: { object: { id: "pi_fail_1", amount: 50000, metadata: { contractId: "c4" } } },
      })
      setupMockContract(null)
      const req = new Request("https://example.com/api/webhooks/stripe", {
        method: "POST",
        headers: { "stripe-signature": "valid" },
        body: JSON.stringify({}),
      })
      const resp = await POST(req)
      expect(resp.status).toBe(200)
    })
  })

  describe("idempotency - duplicate event", () => {
    it("processes duplicate event without duplicate fund_status update", async () => {
      mockConstructEvent.mockReturnValue({
        type: "payment_intent.succeeded",
        data: { object: { id: "pi_dup_1", amount: 50000, metadata: { contractId: "c5" } } },
      })
      const { updateFn } = setupMockContract({ id: "c5", fund_status: "PENDING", customer_id: "u1", provider_id: "u2" })
      function makeReq() {
        return new Request("https://example.com/api/webhooks/stripe", {
          method: "POST",
          headers: { "stripe-signature": "valid" },
          body: JSON.stringify({}),
        })
      }

      await POST(makeReq())
      setupMockContract({ id: "c5", fund_status: "HELD", customer_id: "u1", provider_id: "u2" })
      await POST(makeReq())

      const heldUpdates = updateFn.mock.calls.filter(
(c: unknown[]) => (c[0] as Record<string, string>)?.fund_status === "HELD")
      expect(heldUpdates.length).toBe(1)
    })
  })
})
