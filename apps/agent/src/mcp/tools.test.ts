import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { memoryDb, type Seeded } from '../../test/pg.ts'
import { get, neighbors, timeline } from './browse.ts'
import { stamp } from './context.ts'
import { entity } from './entity.ts'
import { facts } from './facts.ts'
import { coverage, metrics } from './metrics.ts'
import { fuse, search } from './search.ts'
import { checkSelect, sql } from './sql.ts'

const DAY = { from: '2026-12-16T22:30:00.000Z', to: '2026-12-17T22:30:00.000Z' }
const WIDE = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-19T00:00:00.000Z' }
const NOW = '2026-12-19T10:00:00.000Z'

let db: Seeded
beforeAll(async () => {
  db = await memoryDb()
})
afterAll(() => db.close())

const ids = (rows: { id?: unknown }[]) => rows.map((r) => String(r.id))

describe('stamp', () => {
  it('writes UTC ISO text and an IST label beside every timestamp', () => {
    const out = stamp({
      ts: new Date('2026-12-17T05:05:00Z'),
      end: '2026-12-17T06:00:00+00:00',
      built_at: '2026-12-17T12:00:00Z',
      nested: [{ valid_from: '2026-12-17T22:30:00Z', name: 'x' }],
      n: 3,
    })
    expect(out).toEqual({
      ts: '2026-12-17T05:05:00.000Z',
      ts_ist: 'Thu 2026-12-17 10:35 IST',
      end: '2026-12-17T06:00:00.000Z',
      end_ist: 'Thu 2026-12-17 11:30 IST',
      built_at: '2026-12-17T12:00:00.000Z',
      nested: [
        {
          valid_from: '2026-12-17T22:30:00.000Z',
          valid_from_ist: 'Fri 2026-12-18 04:00 IST',
          name: 'x',
        },
      ],
      n: 3,
    })
  })
})

describe('rank fusion', () => {
  it('adds 1/(60+rank) per list and puts rows found twice first', () => {
    const fused = fuse([
      ['a', 'b'],
      ['b', 'c'],
    ])
    expect(fused.map((f) => f.id)).toEqual(['b', 'a', 'c'])
    expect(fused[0]?.score).toBeCloseTo(1 / 62 + 1 / 61)
    expect(fused[1]?.score).toBeCloseTo(1 / 61)
  })
})

describe('search', () => {
  const base = { ...DAY, limit: 10 }

  it('finds episodes by words and drills into their captures', async () => {
    const out = await search(db, { ...base, q: 'stripe webhook', level: 'episode' })
    expect(out.level).toBe('episode')
    expect(ids(out.results)).toEqual(['e1'])
    expect(out.results[0]?.captures).toMatchObject([{ id: 'f1' }])
  })

  it('matches any of the words when no row has all of them', async () => {
    const out = await search(db, { ...base, q: 'stripe webhook error', level: 'episode' })
    expect(ids(out.results)).toEqual(['e1'])
    const captures = await search(db, { ...base, q: 'stripe handler zebra', level: 'capture' })
    expect(ids(captures.results)).toEqual(['f1'])
  })

  it('finds episodes by a misspelt title through trigrams', async () => {
    const out = await search(db, { ...base, q: 'paymnts', level: 'episode' })
    expect(ids(out.results)).toEqual(['e1'])
  })

  it('ranks a row found by both lists above one found by one', async () => {
    const out = await search(db, { ...base, q: 'trigram research', level: 'episode' })
    expect(ids(out.results)[0]).toBe('e2')
  })

  it('keeps episodes outside the range out', async () => {
    const out = await search(db, { ...base, q: 'standup', level: 'episode' })
    expect(out.results).toEqual([])
    const wide = await search(db, { ...WIDE, limit: 10, q: 'standup', level: 'episode' })
    expect(ids(wide.results)).toEqual(['e0'])
  })

  it('finds an exact string in visible text and skips junk captures', async () => {
    const out = await search(db, { ...base, q: 'ERR_CONNECTION_RESET', level: 'capture' })
    expect(ids(out.results)).toEqual(['f1'])
    const junk = await search(db, { ...base, q: 'webhook connection', level: 'capture' })
    expect(ids(junk.results)).not.toContain('f3')
  })

  it('finds captures by a url fragment through trigrams', async () => {
    const out = await search(db, { ...base, q: 'pgtrgm.html', level: 'capture' })
    expect(ids(out.results)).toContain('f2')
  })

  it('searches cards and honours the limit', async () => {
    const out = await search(db, { ...base, q: 'webhook or trigram', level: 'card', limit: 1 })
    expect(out.level).toBe('card')
    expect(out.results).toHaveLength(1)
  })

  it('falls back to cards when the range has no episodes', async () => {
    const bare = await memoryDb()
    await bare.q('DELETE FROM episodes')
    const out = await search(bare, { ...base, q: 'webhook', level: 'episode' })
    expect(out.level).toBe('card')
    expect(out.note).toMatch(/no episodes/)
    expect(ids(out.results)).toEqual(['c1'])
    await bare.close()
  })
})

describe('timeline, neighbors and get', () => {
  it('lists episodes in order', async () => {
    const out = await timeline(db, DAY, 'episode')
    expect(ids(out.rows)).toEqual(['e1', 'e2'])
  })

  it('lists cards and day digests', async () => {
    expect(ids((await timeline(db, DAY, 'card')).rows)).toEqual(['c1', 'c2'])
    expect(ids((await timeline(db, DAY, 'day')).rows)).toEqual(['2026-12-17'])
    expect((await timeline(db, WIDE, 'day')).rows).toHaveLength(1)
  })

  it('shows cards when the range has no episodes', async () => {
    const out = await timeline(
      db,
      { from: '2026-12-17T05:30:00Z', to: '2026-12-17T05:40:00Z' },
      'episode',
    )
    expect(out.level).toBe('card')
    expect(out.rows).toEqual([])
    const bare = await memoryDb()
    await bare.q('DELETE FROM episodes')
    const cards = await timeline(bare, DAY, 'episode')
    expect(cards.level).toBe('card')
    expect(ids(cards.rows)).toEqual(['c1', 'c2'])
    await bare.close()
  })

  it('finds the episodes before and after one', async () => {
    const both = await neighbors(db, 'e1', 'both', 3)
    expect(both).toMatchObject({ kind: 'episode', before: [{ id: 'e0' }], after: [{ id: 'e2' }] })
    const after = await neighbors(db, 'e1', 'after', 1)
    expect(after).toMatchObject({ before: [], after: [{ id: 'e2' }] })
    const before = await neighbors(db, 'e2', 'before', 5)
    expect(before).toMatchObject({ before: [{ id: 'e0' }, { id: 'e1' }], after: [] })
  })

  it('falls back to cards and reports an unknown id', async () => {
    expect(await neighbors(db, 'c1', 'after', 2)).toMatchObject({
      kind: 'card',
      after: [{ id: 'c2' }],
    })
    expect(await neighbors(db, 'nope', 'both', 2)).toEqual({ found: false })
  })

  it('returns one row in full without search vectors', async () => {
    const capture = await get(db, 'f1')
    expect(capture).toMatchObject({ found: true, kind: 'capture' })
    const row = (capture as { row: Record<string, unknown> }).row
    expect(row.visible_text).toMatch(/ERR_CONNECTION_RESET/)
    expect(row).not.toHaveProperty('tsv')
    expect(row).not.toHaveProperty('tsv_simple')
    expect(await get(db, 'c2')).toMatchObject({ kind: 'card' })
    expect(await get(db, 'e1')).toMatchObject({ kind: 'episode' })
    expect(await get(db, 'nope')).toEqual({ found: false })
  })
})

describe('entity', () => {
  it('matches a name, its aliases and a misspelling', async () => {
    for (const name of ['Priya Sharma', 'Priya', 'PS', 'Priyaa']) {
      const out = await entity(db, name, WIDE)
      expect(ids(out.matches.map((m) => m.entity)), name).toEqual(['n1'])
    }
  })

  it('gives the mention timeline inside the range and first and last seen', async () => {
    const wide = (await entity(db, 'Priya', WIDE)).matches[0]
    expect(wide?.aliases).toHaveLength(2)
    expect(wide?.in_range).toMatchObject({ n: 2 })
    expect(ids(wide?.mentions ?? [])).toEqual(['m0', 'm1'])
    expect(wide?.entity).toMatchObject({ last_seen: new Date('2026-12-17T05:05:00Z') })
    const day = (await entity(db, 'Priya', DAY)).matches[0]
    expect(day?.in_range).toMatchObject({ n: 1 })
  })

  it('says so when nothing matches', async () => {
    const out = await entity(db, 'Zebulon', WIDE)
    expect(out.matches).toEqual([])
    expect(out).toHaveProperty('note')
  })
})

describe('facts', () => {
  const range = WIDE
  const run = (over: Partial<Parameters<typeof facts>[1]> = {}) =>
    facts(db, { kind: undefined, person: undefined, status: undefined, range, asOf: NOW, ...over })

  it('gives each promise its latest event as of the date', async () => {
    const now = await run({ kind: 'promise' })
    expect(now.commitments?.map((c) => [c.id, c.status_as_of])).toEqual([
      ['k2', 'open'],
      ['k1', 'done'],
    ])
    const earlier = await run({ kind: 'promise', asOf: '2026-12-17T12:00:00Z' })
    expect(earlier.commitments?.find((c) => c.id === 'k1')).toMatchObject({
      status_as_of: 'open',
      latest_event: 'opened',
    })
  })

  it('filters by status and person', async () => {
    expect(ids((await run({ kind: 'promise', status: 'open' })).commitments ?? [])).toEqual(['k2'])
    expect(ids((await run({ kind: 'promise', person: 'priya' })).commitments ?? [])).toEqual(['k1'])
  })

  it('hides promises made after the as-of time', async () => {
    const out = await run({ kind: 'promise', asOf: '2026-12-17T05:00:00Z' })
    expect(out.commitments).toEqual([])
  })

  it('reads facts valid as of a time, and leaves commitments out', async () => {
    const out = await run({ kind: 'decision' })
    expect(ids(out.facts ?? [])).toEqual(['x1'])
    expect(out.commitments).toBeUndefined()
    expect((await run({ kind: 'decision', asOf: '2026-12-17T06:00:00Z' })).facts).toEqual([])
    expect((await run({ kind: 'deadline' })).facts).toEqual([])
  })

  it('lists action items from captures', async () => {
    const out = await run({ kind: 'action_item', person: 'invoice' })
    expect(ids(out.action_items ?? [])).toEqual(['f1'])
  })

  it('returns promises and facts when no kind is given', async () => {
    const out = await run()
    expect(out.commitments).toHaveLength(2)
    expect(out.facts).toHaveLength(1)
    expect(out.as_of).toBe(NOW)
  })
})

describe('metrics', () => {
  it('counts tick minutes exactly', async () => {
    const out = await metrics(db, DAY, 'total')
    expect(out.rows).toMatchObject([
      { key: 'total', active_min: 34, focus_min: 34, idle_min: 6, locked_min: 0, ticks: 20 },
    ])
  })

  it('groups by app, day and week', async () => {
    const apps = await metrics(db, DAY, 'app')
    expect(apps.rows.map((r) => [r.key, r.active_min])).toEqual([
      ['Code', 22],
      ['Chrome', 12],
    ])
    const day = await metrics(db, WIDE, 'day')
    expect(day.rows.map((r) => r.key)).toEqual(['2026-12-17'])
    expect(day.stored).toMatchObject([{ id: '2026-12-17' }])
    const week = await metrics(db, WIDE, 'week')
    expect(week.rows.map((r) => r.key)).toEqual(['2026-12-14'])
    expect(week.stored).toEqual([])
    const later = { ...db, now: () => new Date('2026-12-21T00:00:00Z') }
    expect((await metrics(later, WIDE, 'week')).stored).toMatchObject([{ id: '2026-W51' }])
  })

  it('assigns a tick to the logical day of its own offset', async () => {
    const out = await metrics(
      db,
      { from: '2026-12-17T22:00:00Z', to: '2026-12-18T01:00:00Z' },
      'day',
    )
    expect(out.rows).toEqual([])
  })

  it('sums card minutes clipped to the range', async () => {
    const cats = await metrics(db, DAY, 'category')
    expect(cats.rows.map((r) => [r.key, r.minutes])).toEqual([
      ['coding', 20],
      ['research', 12],
    ])
    const clipped = await metrics(
      db,
      { from: '2026-12-17T05:10:00Z', to: '2026-12-17T05:30:00Z' },
      'project',
    )
    expect(clipped.rows).toEqual([{ key: 'payments', minutes: 10, cards: 1 }])
    const projects = await metrics(db, DAY, 'project')
    expect(projects.rows.map((r) => r.key)).toEqual(['payments', '(none)'])
  })
})

describe('coverage', () => {
  it('lists coverage rows and gaps between ticks', async () => {
    const out = await coverage(db, DAY)
    expect(out.coverage).toMatchObject([{ id: 'cv1', kind: 'asleep' }])
    expect(out.tick_gaps).toMatchObject([{ gap_min: 34 }])
    expect(out.ticks).toMatchObject({ ticks: 20 })
  })

  it('is empty for a range with no data', async () => {
    const out = await coverage(db, { from: '2026-11-01T00:00:00Z', to: '2026-11-02T00:00:00Z' })
    expect(out.coverage).toEqual([])
    expect(out.tick_gaps).toEqual([])
  })
})

describe('sql', () => {
  it('runs a select and caps the rows', async () => {
    expect((await sql(db, 'select count(*)::int as n from ticks;')).rows).toEqual([{ n: 20 }])
    const many = await sql(db, 'select generate_series(1, 500) as i')
    expect(many.rows).toHaveLength(200)
    expect(many.truncated).toBe(true)
  })

  it('accepts WITH, comments and semicolons inside strings', async () => {
    expect(
      (await sql(db, `/* x */ with a as (select 'p;q' as s) select * from a -- end`)).rows,
    ).toEqual([{ s: 'p;q' }])
  })

  it.each([
    'delete from ticks',
    'insert into ticks select * from ticks',
    'drop table ticks',
    'select 1; select 2',
    'select 1; delete from ticks',
    '',
    '-- select 1',
  ])('rejects %j before it reaches the database', (query) => {
    expect(() => checkSelect(query)).toThrow(RangeError)
  })

  it('still refuses a write hidden inside WITH', async () => {
    await expect(
      sql(db, 'with gone as (delete from ticks returning *) select count(*) from gone'),
    ).rejects.toThrow(/data-modifying|read-only/)
    expect((await sql(db, 'select count(*)::int as n from ticks')).rows).toEqual([{ n: 20 }])
  })

  it('refuses two statements even when the check is skipped', async () => {
    await expect(db.sandbox('select 1; select 2', [])).rejects.toThrow()
  })
})
