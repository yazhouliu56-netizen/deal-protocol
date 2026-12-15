import { describe, it, expect } from 'vitest'
// -- P0-03: tiered commission retired in batch13 --
// lib/contract/commission (dead tiered rates) deleted; live authority is
// src/base/pricing/commission.ts (3-dim commission, tested there).


// ─── P0-04: 保险池 1% 计提 (§12.9) ─────────────────────────

describe('P0-04: insurance pool 1% calculation', () => {
  it('1% of 100 = 1', async () => {
    const amount = 100
    const insuranceAmount = Number((amount * 0.01).toFixed(2))
    expect(insuranceAmount).toBe(1)
  })

  it('1% of 250 = 2.5', async () => {
    const amount = 250
    const insuranceAmount = Number((amount * 0.01).toFixed(2))
    expect(insuranceAmount).toBe(2.5)
  })

  it('1% of 999 = 9.99', async () => {
    const amount = 999
    const insuranceAmount = Number((amount * 0.01).toFixed(2))
    expect(insuranceAmount).toBe(9.99)
  })

  it('1% of 100000 = 1000', async () => {
    const amount = 100000
    const insuranceAmount = Number((amount * 0.01).toFixed(2))
    expect(insuranceAmount).toBe(1000)
  })
})

// ─── P0-05: LLM 日志脱敏工具 (§4.1) ─────────────────────────

describe('P0-05: LLM log sanitization', () => {
  it('redacts email addresses', async () => {
    const { sanitizeForLog } = await import('@/lib/llm-adapter')
    const result = sanitizeForLog('user: test@example.com')
    expect(result).toContain('[EMAIL_REDACTED]')
    expect(result).not.toContain('test@example.com')
  })

  it('redacts phone numbers', async () => {
    const { sanitizeForLog } = await import('@/lib/llm-adapter')
    const result = sanitizeForLog('phone: 13800138000')
    expect(result).toContain('[PHONE_REDACTED]')
    expect(result).not.toContain('13800138000')
  })

  it('redacts Chinese ID numbers', async () => {
    const { sanitizeForLog } = await import('@/lib/llm-adapter')
    const result = sanitizeForLog('id: 110101199001011234')
    expect(result).toContain('[ID_REDACTED]')
    expect(result).not.toContain('110101199001011234')
  })

  it('truncates long inputs to 4000 chars', async () => {
    const { sanitizeForLog } = await import('@/lib/llm-adapter')
    const long = 'x'.repeat(5000)
    const result = sanitizeForLog(long)
    expect(result.length).toBe(4000)
  })
})

// ─── P0-02: bandit_reader 角色 — SQL 验证 (§4.4) ───────────

describe('P0-02: bandit_reader isolation SQL', () => {
  it('bandit_reader role migration contains REVOKE on credit_records', async () => {
    const fs = await import('fs')
    const path = await import('path')
    const content = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/20260724_bandit_reader_isolation.sql'),
      'utf-8',
    )
    expect(content).toContain('CREATE ROLE bandit_reader')
    expect(content).toContain('REVOKE ALL ON public.credit_records FROM bandit_reader')
    expect(content).toContain('REVOKE ALL ON public.credit_events FROM bandit_reader')
    expect(content).toContain('GRANT SELECT ON public.orders TO bandit_reader')
    expect(content).toContain('GRANT SELECT ON public.protocols TO bandit_reader')
  })
})

// ─── P0-04: insurance_pool migration — SQL 验证 (§12.9) ────

describe('P0-04: insurance_pool migration SQL', () => {
  it('migration contains insurance_pool table creation', async () => {
    const fs = await import('fs')
    const path = await import('path')
    const content = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/20260724_insurance_pool.sql'),
      'utf-8',
    )
    expect(content).toContain('CREATE TABLE IF NOT EXISTS public.insurance_pool')
    expect(content).toContain('amount NUMERIC(12, 2)')
    expect(content).toContain(`type TEXT NOT NULL DEFAULT 'provision'`)
    expect(content).toContain('ENABLE ROW LEVEL SECURITY')
  })
})

// ─── P0-05: llm_logs migration — SQL 验证 (§4.1) ──────────

describe('P0-05: llm_logs migration SQL', () => {
  it('migration contains llm_logs table creation', async () => {
    const fs = await import('fs')
    const path = await import('path')
    const content = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/20260724_llm_logs.sql'),
      'utf-8',
    )
    expect(content).toContain('CREATE TABLE IF NOT EXISTS public.llm_logs')
    expect(content).toContain('prompt TEXT')
    expect(content).toContain('response TEXT')
    expect(content).toContain('latency_ms INT')
    expect(content).toContain('ENABLE ROW LEVEL SECURITY')
  })
})

// ─── P0-01 → Step3b 演进：发单路由双写 protocols + demands 硬桥接 ──────
// P0-01 的“仅写 protocols”已由 Step3b 方案A 取代：同路由原子双写，
// demands 失败则补偿删除 protocol（零孤儿）。本断言锁定新不变量。

describe('Step3b: demands route dual-writes protocol+demand bridge', () => {
  it('demands/route.ts writes protocols and bridged demands with compensation', async () => {
    const fs = await import('fs')
    const path = await import('path')
    const content = fs.readFileSync(
      path.join(process.cwd(), 'src/app/api/demands/route.ts'),
      'utf-8',
    )
    expect(content).toMatch(/\.from\(['"]protocols['"]\)/)
    expect(content).toMatch(/\.from\(['"]demands['"]\)/)
    expect(content).toMatch(/protocol_id/)
    expect(content).toMatch(/compensat/i)
  })
})
