import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from '../src/migrate.ts'
import type { Query } from '../src/query.ts'
import { checkSetupCode, consumeSetupCode, createSetupCode, hashSetupCode } from '../src/setup.ts'
import { memoryDb } from './pg.ts'

let q: Query
let close: () => Promise<void>

beforeAll(async () => {
  ;({ q, close } = await memoryDb())
  await migrate(q)
})
afterAll(() => close())

describe('hashSetupCode', () => {
  it('is a sha256 hex digest that ignores case and padding', () => {
    expect(hashSetupCode('abcd2345')).toMatch(/^[0-9a-f]{64}$/)
    expect(hashSetupCode(' abcd2345 ')).toBe(hashSetupCode('ABCD2345'))
    expect(hashSetupCode('ABCD2346')).not.toBe(hashSetupCode('ABCD2345'))
  })
})

describe('createSetupCode', () => {
  it('returns 8 characters and stores only the hash, valid for 15 minutes', async () => {
    const code = await createSetupCode(q)
    expect(code).toMatch(/^[A-Z2-9]{8}$/)
    const rows = await q(
      `SELECT hash, used_at, extract(epoch FROM expires_at - now())::int AS left FROM setup_codes WHERE hash = $1`,
      [hashSetupCode(code)],
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]?.used_at).toBeNull()
    expect(Number(rows[0]?.left)).toBeGreaterThan(14 * 60)
    expect(Number(rows[0]?.left)).toBeLessThanOrEqual(15 * 60)
    expect(JSON.stringify(rows)).not.toContain(code)
  })
})

describe('consumeSetupCode', () => {
  it('accepts a fresh code once, in any case', async () => {
    const code = await createSetupCode(q)
    expect(await consumeSetupCode(q, code.toLowerCase())).toBe(true)
    expect(await consumeSetupCode(q, code)).toBe(false)
  })

  it('checks a code without using it', async () => {
    const code = await createSetupCode(q)
    expect(await checkSetupCode(q, code)).toBe(true)
    expect(await checkSetupCode(q, code)).toBe(true)
    await consumeSetupCode(q, code)
    expect(await checkSetupCode(q, code)).toBe(false)
    expect(await checkSetupCode(q, 'NOSUCH22')).toBe(false)
  })

  it('rejects an expired code and an unknown code', async () => {
    await q(`INSERT INTO setup_codes (hash, expires_at) VALUES ($1, now() - interval '1 second')`, [
      hashSetupCode('EXPIRED2'),
    ])
    expect(await consumeSetupCode(q, 'EXPIRED2')).toBe(false)
    expect(await consumeSetupCode(q, 'NOSUCH22')).toBe(false)
  })
})
