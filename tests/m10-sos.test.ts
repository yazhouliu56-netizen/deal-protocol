import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/supabase-client', () => ({
  getServiceClient: vi.fn(),
}))

vi.mock('@/modules/m11-evidence-log/evidence-chain', () => ({
  appendEvidence: vi.fn(),
}))

vi.mock('@/modules/m07-credit/credit-engine', () => ({
  updateCredit: vi.fn(),
}))

vi.mock('@/lib/remote/service', () => ({
  pauseOrResumeContract: vi.fn(),
}))

import { getServiceClient } from '@/lib/supabase-client'
import { appendEvidence } from '@/modules/m11-evidence-log/evidence-chain'
import { updateCredit } from '@/modules/m07-credit/credit-engine'
import { pauseOrResumeContract } from '@/lib/remote/service'
import { triggerSOS, getSOSStatus, resolveSosHouseholdAlertIds, notifySosHouseholdAlerts } from '@/modules/m10-sos/sos-service'

class MockChain {
  readonly from = vi.fn(() => this)
  readonly select = vi.fn(() => this)
  readonly eq = vi.fn(() => this)
  readonly in = vi.fn(() => this)
  readonly order = vi.fn(() => this)
  readonly limit = vi.fn(() => this)
  readonly update = vi.fn(() => this)
  readonly insert = vi.fn(() => this)
  readonly delete = vi.fn(() => this)
  readonly single = vi.fn()
  readonly maybeSingle = vi.fn()
  readonly then = vi.fn((resolve) => resolve({ data: null, error: null }))
}

describe('M10 SOS Service', () => {
  let chain: MockChain

  beforeEach(() => {
    chain = new MockChain()
    getServiceClient.mockReturnValue({ from: chain.from })
    chain.single.mockResolvedValue({ data: null, error: null })
    chain.maybeSingle.mockResolvedValue({ data: null, error: null })
    appendEvidence.mockResolvedValue({
      id: 'ev-1',
      protocol_id: 'proto-1',
      order_id: null,
      event_type: 'sos',
      payload: {},
      payload_ref: null,
      captured_by: 'user-1',
      hash: 'abc',
      prev_hash: 'GENESIS',
      created_at: '2026-01-01T00:00:00Z',
    })
    updateCredit.mockResolvedValue({ success: true })
    vi.mocked(pauseOrResumeContract).mockReset()
    vi.mocked(pauseOrResumeContract).mockResolvedValue({ paused: true } as never)
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it('triggerSOS freezes the protocol (status -> disputed)', async () => {
    chain.single.mockResolvedValue({ data: null, error: null })

    await triggerSOS({ userId: 'user-1', protocolId: 'proto-1', latitude: 31.2, longitude: 121.5 })

    expect(chain.from).toHaveBeenCalledWith('protocols')
    expect(chain.update).toHaveBeenCalledWith({ status: 'disputed' })
    expect(chain.eq).toHaveBeenCalledWith('id', 'proto-1')
  })

  it('triggerSOS writes evidence_log', async () => {
    chain.single.mockResolvedValue({ data: null, error: null })

    await triggerSOS({ userId: 'user-1', protocolId: 'proto-1', latitude: 31.2, longitude: 121.5 })

    expect(appendEvidence).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'sos', protocolId: 'proto-1' }),
    )
  })

  it('triggerSOS suspends provider (is_online -> false)', async () => {
    chain.single.mockResolvedValue({ data: { provider_id: 'provider-1', category: 'cleaning' }, error: null })

    await triggerSOS({ userId: 'user-1', protocolId: 'proto-1', latitude: 31.2, longitude: 121.5 })

    expect(chain.from).toHaveBeenCalledWith('provider_categories')
    expect(chain.update).toHaveBeenCalledWith({ is_online: false })
    expect(chain.eq).toHaveBeenCalledWith('user_id', 'provider-1')
  })

  it('triggerSOS suspends matched_provider_id even when protocols.provider_id is empty', async () => {
    chain.maybeSingle
      .mockResolvedValueOnce({ data: { id: 'dem-1', demander_id: 'cust-1', matched_provider_id: 'prov-real', account_group_id: null }, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValue({ data: null, error: null })

    const result = await triggerSOS({ userId: 'user-1', protocolId: 'proto-1', latitude: 31.2, longitude: 121.5 })

    expect(chain.update).toHaveBeenCalledWith({ is_online: false })
    expect(chain.eq).toHaveBeenCalledWith('user_id', 'prov-real')
    expect((result as { providerSuspended?: boolean }).providerSuspended).toBe(true)
  })

  it('triggerSOS freezes HELD contract via pauseOrResumeContract with SOS reason', async () => {
    chain.maybeSingle
      .mockResolvedValueOnce({ data: { id: 'dem-1', demander_id: 'cust-1', matched_provider_id: 'prov-real', account_group_id: null }, error: null })
      .mockResolvedValueOnce({ data: { id: 'ct-1', provider_id: 'prov-real', customer_id: 'cust-1', account_group_id: null, fund_status: 'HELD', paused_at: null }, error: null })
      .mockResolvedValue({ data: null, error: null })

    const result = await triggerSOS({ userId: 'cust-1', protocolId: 'proto-1', latitude: 31.2, longitude: 121.5 })

    expect(pauseOrResumeContract).toHaveBeenCalledWith(
      expect.anything(),
      'ct-1',
      'cust-1',
      'pause',
      expect.objectContaining({ reason: expect.stringContaining('SOS') }),
    )
    expect((result as { contractFrozen?: boolean }).contractFrozen).toBe(true)
  })

  it('triggerSOS idempotent: already-paused and non-HELD contracts are not re-paused', async () => {
    chain.maybeSingle
      .mockResolvedValueOnce({ data: { id: 'dem-1', demander_id: 'cust-1', matched_provider_id: 'prov-real', account_group_id: null }, error: null })
      .mockResolvedValueOnce({ data: { id: 'ct-1', provider_id: 'prov-real', customer_id: 'cust-1', account_group_id: null, fund_status: 'HELD', paused_at: '2026-01-01T00:00:00Z' }, error: null })
      .mockResolvedValue({ data: null, error: null })
    await triggerSOS({ userId: 'cust-1', protocolId: 'proto-1', latitude: 31.2, longitude: 121.5 })
    expect(pauseOrResumeContract).not.toHaveBeenCalled()

    vi.mocked(pauseOrResumeContract).mockClear()
    chain.maybeSingle
      .mockResolvedValueOnce({ data: { id: 'dem-1', demander_id: 'cust-1', matched_provider_id: 'prov-real', account_group_id: null }, error: null })
      .mockResolvedValueOnce({ data: { id: 'ct-1', provider_id: 'prov-real', customer_id: 'cust-1', account_group_id: null, fund_status: 'PENDING_HELD', paused_at: null }, error: null })
      .mockResolvedValue({ data: null, error: null })
    await triggerSOS({ userId: 'cust-1', protocolId: 'proto-1', latitude: 31.2, longitude: 121.5 })
    expect(pauseOrResumeContract).not.toHaveBeenCalled()
  })

  it('getSOSStatus returns correct status for normal state', async () => {
    chain.single
      .mockResolvedValueOnce({ data: { status: 'matching', provider_id: 'p1' }, error: null })
    chain.maybeSingle
      .mockResolvedValueOnce({ data: { is_online: true }, error: null })
      .mockResolvedValueOnce({ data: null, error: null })

    const result = await getSOSStatus('proto-1')

    expect(result).toEqual({
      sosTriggered: false,
      protocolStatus: 'matching',
      providerSuspended: false,
    })
  })

  it('SOS without provider_id does not crash', async () => {
    chain.single
      .mockResolvedValueOnce({ data: { status: 'completed', provider_id: null }, error: null })
    chain.maybeSingle
      .mockResolvedValueOnce({ data: null, error: null })

    const result = await getSOSStatus('proto-1')

    expect(result).toEqual({
      sosTriggered: false,
      protocolStatus: 'completed',
      providerSuspended: false,
    })
  })
})

// ── 第1A刀：家庭户主/代付管理员同步告警（去重）──
type Row = Record<string, unknown>
class FakeQuery {
  filters: Array<[string, unknown]> = []
  constructor(private rows: Row[], private onInsert: (row: Row) => void) {}
  select() { return this }
  eq(field: string, value: unknown) { this.filters.push([field, value]); return this }
  in() { return this }
  order() { return this }
  limit() { return this }
  gt() { return this }
  update() { return this }
  delete() { return this }
  private filtered() { return this.rows.filter((r) => this.filters.every(([f, v]) => r[f] === v)) }
  maybeSingle() { return Promise.resolve({ data: this.filtered()[0] ?? null, error: null }) }
  single() { return Promise.resolve({ data: this.filtered()[0] ?? null, error: null }) }
  insert(row: Row) { this.onInsert(row); return Promise.resolve({ error: null }) }
  then(resolve: (v: { data: Row[]; error: null }) => void) { resolve({ data: this.filtered(), error: null }) }
}
function makeFakeSvc(tables: Record<string, Row[]>) {
  const inserted: Array<{ table: string; row: Row }> = []
  const svc = {
    from: (table: string) => new FakeQuery(tables[table] ?? [], (row) => inserted.push({ table, row })),
  }
  return { svc: svc as never, inserted }
}
const householdTables = (): Record<string, Row[]> => ({
  group_members: [
    { user_id: 'owner-1', member_role: 'payer_admin', group_id: 'g-1' },
    { user_id: 'child-1', member_role: 'payer_admin', group_id: 'g-1' },
    { user_id: 'child-2', member_role: 'payer_admin', group_id: 'g-1' },
    { user_id: 'elder-1', member_role: 'elder_member', group_id: 'g-1' },
  ],
  account_groups: [{ id: 'g-1', owner_user_id: 'owner-1' }],
})

describe('SOS household alerts (第1A刀)', () => {
  it('resolveSosHouseholdAlertIds returns owner + payer_admins deduped, excluding demander/actor', async () => {
    const { svc } = makeFakeSvc(householdTables())
    const ids = await resolveSosHouseholdAlertIds(svc, {
      accountGroupId: 'g-1', demanderId: 'elder-1', actorId: 'prov-1', fundStatus: 'HELD',
    })
    expect(ids).toEqual(['owner-1', 'child-1', 'child-2'])
  })

  it('notifySosHouseholdAlerts skips already-notified admins (no duplicate insert)', async () => {
    const { svc, inserted } = makeFakeSvc(householdTables())
    const fresh = await notifySosHouseholdAlerts(svc, {
      accountGroupId: 'g-1', demanderId: 'elder-1', actorId: 'prov-1', fundStatus: 'HELD',
      message: 'SOS household alert', alreadyNotified: new Set(['child-1']),
    })
    expect(fresh).toEqual(['owner-1', 'child-2'])
    const notif = inserted.filter((i) => i.table === 'notifications')
    expect(notif.map((i) => i.row.user_id)).toEqual(['owner-1', 'child-2'])
  })

  it('no group -> no household alerts, no crash', async () => {
    const { svc } = makeFakeSvc(householdTables())
    await expect(resolveSosHouseholdAlertIds(svc, {
      accountGroupId: null, demanderId: 'elder-1', actorId: 'prov-1', fundStatus: null,
    })).resolves.toEqual([])
  })
})
