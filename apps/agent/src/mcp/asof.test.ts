import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { memoryDb, type Seeded } from '../../test/pg.ts'
import { get, neighbors, timeline } from './browse.ts'
import { entity } from './entity.ts'
import { coverage, metrics } from './metrics.ts'
import { search } from './search.ts'

const WIDE = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-19T00:00:00.000Z' }
const AFTER_E1 = '2026-12-17T05:30:00.000Z'
const MENTION_DAY = '2026-12-10T06:00:00.000Z'

let db: Seeded
beforeAll(async () => {
  db = await memoryDb()
})
afterAll(() => db.close())

const at = (iso: string): Seeded => ({ ...db, now: () => new Date(iso) })
const ids = (rows: { id?: unknown }[]) => rows.map((r) => String(r.id))

describe('as-of search and timeline', () => {
  it('hides episodes, cards and captures that end after the asked time', async () => {
    const ctx = at(AFTER_E1)
    const found = await search(ctx, { q: 'trigram', ...WIDE, level: 'episode', limit: 10 })
    expect(found.results).toEqual([])
    const cards = await search(ctx, { q: 'trigram', ...WIDE, level: 'card', limit: 10 })
    expect(cards.results).toEqual([])
    const captures = await search(ctx, { q: 'pg_trgm', ...WIDE, level: 'capture', limit: 10 })
    expect(captures.results).toEqual([])
    expect(ids((await timeline(ctx, WIDE, 'episode')).rows)).toEqual(['e0', 'e1'])
    expect(ids((await timeline(ctx, WIDE, 'card')).rows)).toEqual(['c1'])
  })

  it('keeps an episode that is still running out of the results', async () => {
    const running = at('2026-12-17T05:10:00.000Z')
    const out = await search(running, { q: 'webhook', ...WIDE, level: 'episode', limit: 10 })
    expect(ids(out.results)).toEqual([])
    expect(ids((await timeline(running, WIDE, 'episode')).rows)).toEqual(['e0'])
  })

  it('shows a day digest only once the logical day has closed', async () => {
    expect((await timeline(at(AFTER_E1), WIDE, 'day')).rows).toEqual([])
    const closed = at('2026-12-17T22:30:00.000Z')
    expect(ids((await timeline(closed, WIDE, 'day')).rows)).toEqual(['2026-12-17'])
  })
})

describe('as-of neighbors and get', () => {
  it('stops the after side at the asked time and refuses a later anchor', async () => {
    const ctx = at(AFTER_E1)
    const near = await neighbors(ctx, 'e1', 'after', 3)
    expect(near).toMatchObject({ after: [] })
    expect(await neighbors(ctx, 'e2', 'both', 3)).toEqual({ found: false })
  })

  it('returns only rows that exist at the asked time', async () => {
    const ctx = at(AFTER_E1)
    expect(await get(ctx, 'f1')).toMatchObject({ found: true, kind: 'capture' })
    expect(await get(ctx, 'e1')).toMatchObject({ found: true, kind: 'episode' })
    for (const id of ['f2', 'c2', 'e2']) expect(await get(ctx, id)).toEqual({ found: false })
  })
})

describe('as-of metrics and coverage', () => {
  it('counts only ticks and cards up to the asked time', async () => {
    const ctx = at(AFTER_E1)
    const total = await metrics(ctx, WIDE, 'total')
    expect(total.rows).toMatchObject([{ active_min: 22, idle_min: 6, ticks: 14 }])
    const cats = await metrics(ctx, WIDE, 'category')
    expect(cats.rows.map((r) => [r.key, r.minutes])).toEqual([['coding', 20]])
  })

  it('holds back day and week rollups that have not closed', async () => {
    const day = await metrics(at(AFTER_E1), WIDE, 'day')
    expect(day.stored).toEqual([])
    const week = await metrics(at('2026-12-18T00:00:00.000Z'), WIDE, 'week')
    expect(week.stored).toEqual([])
  })

  it('shows a coverage span that ends later as still open', async () => {
    const out = await coverage(at(AFTER_E1), WIDE)
    expect(out.coverage).toMatchObject([{ id: 'cv1', to_ts: null }])
    expect(out.ticks).toMatchObject({ ticks: 14 })
  })
})

describe('as-of entity', () => {
  it('derives last seen from mentions up to the asked time', async () => {
    const early = (await entity(at(MENTION_DAY), 'Priya', WIDE)).matches[0]
    expect(early?.entity).toMatchObject({ id: 'n1', last_seen: new Date('2026-12-10T05:00:00Z') })
    expect(ids(early?.mentions ?? [])).toEqual(['m0'])
  })

  it('does not know an entity before it was first seen', async () => {
    const out = await entity(at('2026-11-30T00:00:00.000Z'), 'Priya', WIDE)
    expect(out.matches).toEqual([])
  })
})
