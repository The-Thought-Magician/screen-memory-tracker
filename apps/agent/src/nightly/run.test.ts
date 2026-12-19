import type { Query } from '@smt/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  deps,
  fake,
  idsIn,
  lines,
  NOW,
  nightlyDb,
  ok,
  seedDay,
  seedPromise,
  wipe,
} from '../../test/nightly.ts'
import { runNightly } from './run.ts'

let q: Query
let close: () => Promise<void>

beforeAll(async () => {
  ;({ q, close } = await nightlyDb())
})
afterAll(() => close())
beforeEach(() => wipe(q))

const WEEK_DAY = '2026-12-07'

// Answers each kind of call from the ids found in its prompt.
const kind = (schema: object) => Object.keys((schema as { properties: object }).properties)[0]
const claude = () =>
  fake((prompt, schema) => {
    switch (kind(schema)) {
      case 'episodes':
        return ok({
          episodes: idsIn(prompt, 'ep-').map((id) => ({
            id,
            title: 'Webhook work',
            summary: 'Worked for 25 minutes.',
          })),
        })
      case 'merges':
        return ok({ merges: [], done: [] })
      case 'facts':
        return ok({ facts: [] })
      case 'assignments':
        return ok({ assignments: [] })
      default:
        return prompt.includes('weekly digest')
          ? ok({ lines: lines(3, WEEK_DAY), projects: [] })
          : ok({ lines: lines(5, idsIn(prompt, 'ep-')[0] ?? ''), open_loops: [] })
    }
  })
const order = (f: ReturnType<typeof claude>) => f.schemas.map(kind)
const digests = async () =>
  (await q('SELECT id, digest IS NOT NULL AS has FROM days ORDER BY id')).map(
    (r) => `${r.id}:${r.has}`,
  )

describe('runNightly', () => {
  it('runs titles, promises, facts, projects and digest in that order for a closed day', async () => {
    await seedDay(q, '2026-12-18')
    await q("UPDATE captures SET visible_text = 'Sent the invoice to Priya'")
    await seedPromise(q, 'k1', { created_ts: '2026-12-18T07:00:00Z' })
    await seedPromise(q, 'k2', { created_ts: '2026-12-18T08:00:00Z', capture_id: 'f-2' })
    const f = claude()
    const result = await runNightly(deps(q, f.claude), NOW)
    expect(order(f)).toEqual(['episodes', 'merges', 'facts', 'assignments', 'lines'])
    expect(result).toMatchObject({ calls: 5, stopped: null, clean: true })
    expect(await digests()).toEqual(['2026-12-18:true'])
  })

  it('does nothing on a repeat run', async () => {
    await seedDay(q, '2026-12-18')
    const first = claude()
    await runNightly(deps(q, first.claude), NOW)
    const again = claude()
    const result = await runNightly(deps(q, again.claude), NOW)
    expect(again.prompts).toHaveLength(0)
    expect(result).toMatchObject({ calls: 0, done: [], clean: true })
    expect((await q('SELECT count(*)::int AS n FROM call_ledger'))[0]?.n).toBe(first.prompts.length)
  })

  it('catches up over 3 missed days, newest first', async () => {
    for (const day of ['2026-12-16', '2026-12-17', '2026-12-18']) await seedDay(q, day)
    const f = claude()
    const result = await runNightly(deps(q, f.claude, { dailyCap: 20 }), NOW)
    expect(await digests()).toEqual(['2026-12-16:true', '2026-12-17:true', '2026-12-18:true'])
    expect(result).toMatchObject({ calls: 12, clean: true })
    const digestPrompts = f.prompts.filter((_, i) => kind(f.schemas[i] ?? {}) === 'lines')
    expect(digestPrompts.map((p) => /logical day is (\S+)/.exec(p)?.[1])).toEqual([
      '2026-12-18',
      '2026-12-17',
      '2026-12-16',
    ])
  })

  it('stops at the daily cap and finishes on a later run after the window passes', async () => {
    for (const day of ['2026-12-17', '2026-12-18']) await seedDay(q, day)
    const f = claude()
    const first = await runNightly(deps(q, f.claude, { dailyCap: 6 }), NOW)
    expect(first).toMatchObject({ calls: 6, stopped: 'capped', clean: false })
    expect(await digests()).toEqual(['2026-12-17:false', '2026-12-18:true'])
    const sameDay = await runNightly(
      deps(q, f.claude, { dailyCap: 6 }),
      new Date(NOW.getTime() + 3_600_000),
    )
    expect(sameDay).toMatchObject({ calls: 0, stopped: 'capped' })
    const next = await runNightly(
      deps(q, f.claude, { dailyCap: 6 }),
      new Date(NOW.getTime() + 25 * 3_600_000),
    )
    expect(next.stopped).toBeNull()
    expect(await digests()).toEqual(['2026-12-17:true', '2026-12-18:true'])
  })

  it('stops the whole run on a rate limit', async () => {
    await seedDay(q, '2026-12-18')
    const f = fake(() => ({
      ok: false,
      kind: 'rate_limit',
      message: 'usage limit',
      usage: { input_tokens: 0, output_tokens: 0 },
      duration_ms: 1,
    }))
    const result = await runNightly(deps(q, f.claude), NOW)
    expect(result).toMatchObject({ calls: 1, stopped: 'rate_limit', clean: false })
  })

  it('reports an unclean run when a piece failed, so the caller tries again', async () => {
    await seedDay(q, '2026-12-18')
    const bad = fake(() => ({
      ok: false,
      kind: 'other',
      message: 'boom',
      usage: { input_tokens: 0, output_tokens: 0 },
      duration_ms: 1,
    }))
    const result = await runNightly(deps(q, bad.claude), NOW)
    expect(result.clean).toBe(false)
    expect(result.stopped).toBeNull()
  })

  it('leaves out today, days without a metrics row and days older than 7', async () => {
    await seedDay(q, '2026-12-19')
    await seedDay(q, '2026-12-10')
    const f = claude()
    await runNightly(deps(q, f.claude), NOW)
    expect(f.prompts).toHaveLength(0)
  })

  it('writes the weekly digest after the days, once the week has closed', async () => {
    await seedDay(q, WEEK_DAY, { episodes: 0 })
    await q("UPDATE days SET digest = 'Day digest'")
    await q(
      `INSERT INTO weeks (id, start_day, metrics, deltas, digest, source_ids, prompt_version, model, built_at)
       VALUES ('2026-W50', '2026-12-07', '{"active_min": 120}', '{}', NULL, '{}', 'v', 'code', now())`,
    )
    const f = claude()
    await runNightly(deps(q, f.claude), NOW)
    expect(order(f).at(-1)).toBe('lines')
    expect(f.prompts.at(-1)).toContain('weekly digest (2026-W50')
    expect(
      (await q("SELECT digest IS NOT NULL AS has FROM weeks WHERE id = '2026-W50'"))[0]?.has,
    ).toBe(true)
  })

  it('opens the weekly digest at Monday 04:00 IST and not a minute before', async () => {
    const weeks = async (id: string) =>
      q(
        `INSERT INTO weeks (id, start_day, metrics, deltas, digest, source_ids, prompt_version, model, built_at) VALUES ('${id}', '${id === '2026-W50' ? '2026-12-07' : '2026-11-30'}', '{"active_min": 10}', '{}', NULL, '{}', 'v', 'code', now())`,
      )
    await seedDay(q, WEEK_DAY, { episodes: 0 })
    await q("UPDATE days SET digest = 'Day digest'")
    await weeks('2026-W49')
    await weeks('2026-W50')
    await q("UPDATE weeks SET digest = 'done before' WHERE id = '2026-W49'")
    const f = claude()
    await runNightly(deps(q, f.claude), new Date('2026-12-14T03:59:00+05:30'))
    expect(f.prompts).toHaveLength(0)
    await runNightly(deps(q, f.claude), new Date('2026-12-14T04:00:00+05:30'))
    expect(f.prompts).toHaveLength(1)
    expect(f.prompts[0]).toContain('2026-W50')
  })
})
