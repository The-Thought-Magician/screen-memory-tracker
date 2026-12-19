import type { Query } from '@smt/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { deps, fake, NOW, nightlyDb, ok, wipe } from '../../test/nightly.ts'
import { ask, capFromEnv, marked, openRun, type Verdict } from './ask.ts'

let q: Query
let close: () => Promise<void>

beforeAll(async () => {
  ;({ q, close } = await nightlyDb())
})
afterAll(() => close())
beforeEach(() => wipe(q))

const accept = (output: unknown): Verdict<string> => {
  const bad = (output as { bad?: string[] }).bad ?? []
  return { good: (output as { good?: string[] }).good ?? [], problems: bad }
}
const req = (prompt = 'p', ref = 'r1') => ({
  purpose: 'nightly' as const,
  ref,
  schema: {},
  prompt,
  check: accept,
})
const ledger = () => q('SELECT ref_id, ok, error, purpose FROM call_ledger ORDER BY ts, id')

describe('capFromEnv', () => {
  it('defaults to 8 and rejects bad values', () => {
    expect(capFromEnv({})).toBe(8)
    expect(capFromEnv({ SMT_NIGHTLY_CAP: '3' })).toBe(3)
    expect(capFromEnv({ SMT_NIGHTLY_CAP: '0' })).toBe(8)
    expect(capFromEnv({ SMT_NIGHTLY_CAP: 'x' })).toBe(8)
  })
})

describe('openRun', () => {
  it('counts the nightly and weekly calls of the last 24 hours against the cap', async () => {
    const f = fake(() => ok({ good: ['a'] }))
    const first = await openRun(deps(q, f.claude, { dailyCap: 5 }), NOW)
    await ask(first, req())
    await ask(first, { ...req('p', 'r2'), purpose: 'weekly' })
    expect((await openRun(deps(q, f.claude, { dailyCap: 5 }), NOW)).left).toBe(3)
    const later = new Date(NOW.getTime() + 25 * 3_600_000)
    expect((await openRun(deps(q, f.claude, { dailyCap: 5 }), later)).left).toBe(5)
  })
})

describe('ask', () => {
  it('writes an ok ledger row that marks the piece done', async () => {
    const f = fake(() => ok({ good: ['a'] }))
    const run = await openRun(deps(q, f.claude), NOW)
    const out = await ask(run, req())
    expect(out).toEqual({ good: ['a'], problems: [], stop: null })
    expect(await ledger()).toEqual([{ ref_id: 'r1', ok: true, error: null, purpose: 'nightly' }])
    expect(await marked(run, 'r1')).toBe(true)
    expect(await marked(run, 'other')).toBe(false)
  })

  it('retries once with the problems appended and keeps the good rows of both answers', async () => {
    const f = fake((_, __, n) =>
      ok(n === 1 ? { good: ['a'], bad: ['row b: wrong number 99'] } : { good: ['b'] }),
    )
    const run = await openRun(deps(q, f.claude), NOW)
    const out = await ask(run, req('base'))
    expect(out.good).toEqual(['a', 'b'])
    expect(f.prompts[0]).toBe('base')
    expect(f.prompts[1]).toContain('Your previous answer had these problems')
    expect(f.prompts[1]).toContain('row b: wrong number 99')
    expect((await ledger()).map((r) => r.ok)).toEqual([false, true])
  })

  it('stops after the retry and still marks a piece that has good rows', async () => {
    const f = fake(() => ok({ good: ['a'], bad: ['row c: unknown id'] }))
    const run = await openRun(deps(q, f.claude), NOW)
    const out = await ask(run, req())
    expect(out.problems).toEqual(['row c: unknown id'])
    expect(f.prompts).toHaveLength(2)
    expect((await ledger()).map((r) => r.ok)).toEqual([false, true])
    expect(run.failed).toBe(0)
  })

  it('does not mark a piece where every row was rejected twice', async () => {
    const f = fake(() => ok({ bad: ['nothing valid'] }))
    const run = await openRun(deps(q, f.claude), NOW)
    await ask(run, req())
    expect(await marked(run, 'r1')).toBe(false)
    expect(run.failed).toBe(1)
  })

  it('stops with capped when the retry would pass the cap', async () => {
    const f = fake(() => ok({ good: ['a'], bad: ['x'] }))
    const run = await openRun(deps(q, f.claude, { dailyCap: 1 }), NOW)
    const out = await ask(run, req())
    expect(out.stop).toBe('capped')
    expect(f.prompts).toHaveLength(1)
    expect(await marked(run, 'r1')).toBe(false)
  })

  it('makes no call when the cap is used up', async () => {
    const f = fake(() => ok({}))
    const run = await openRun(deps(q, f.claude, { dailyCap: 0 }), NOW)
    expect((await ask(run, req())).stop).toBe('capped')
    expect(f.prompts).toHaveLength(0)
  })

  it('reports a rate limit and leaves no marker', async () => {
    const f = fake(() => ({
      ok: false,
      kind: 'rate_limit',
      message: 'usage limit',
      usage: { input_tokens: 0, output_tokens: 0 },
      duration_ms: 1,
    }))
    const run = await openRun(deps(q, f.claude), NOW)
    expect((await ask(run, req())).stop).toBe('rate_limit')
    expect(await marked(run, 'r1')).toBe(false)
  })

  it('retries a schema failure once, then gives up on other failures', async () => {
    const bad = (kind: 'schema' | 'other') => ({
      ok: false as const,
      kind,
      message: `${kind} problem`,
      usage: { input_tokens: 5, output_tokens: 0 },
      duration_ms: 1,
    })
    const schema = fake((_, __, n) => (n === 1 ? bad('schema') : ok({ good: ['a'] })))
    expect((await ask(await openRun(deps(q, schema.claude), NOW), req())).good).toEqual(['a'])
    expect(schema.prompts[1]).toContain('schema problem')
    await wipe(q)
    const other = fake(() => bad('other'))
    const run = await openRun(deps(q, other.claude), NOW)
    expect((await ask(run, req())).problems).toEqual(['other problem'])
    expect(other.prompts).toHaveLength(1)
    expect(run.failed).toBe(1)
  })

  it('refuses a prompt over 40k tokens without calling', async () => {
    const f = fake(() => ok({}))
    const run = await openRun(deps(q, f.claude), NOW)
    const out = await ask(run, req('x'.repeat(40_001 * 4)))
    expect(out.problems).toEqual(['input is over the token budget'])
    expect(f.prompts).toHaveLength(0)
    expect(run.left).toBe(8)
  })

  it('gives up on a piece after 4 failures in a day', async () => {
    const f = fake(() => ok({ bad: ['nope'] }))
    const run = await openRun(deps(q, f.claude), NOW)
    await ask(run, req())
    await ask(run, req())
    const calls = f.prompts.length
    const out = await ask(run, req())
    expect(out.problems[0]).toContain('gave up')
    expect(f.prompts).toHaveLength(calls)
  })
})
