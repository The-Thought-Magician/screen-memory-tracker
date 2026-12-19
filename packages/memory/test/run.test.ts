import { migrate, type Query, upsertRows } from '@smt/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { rebuild, rebuildRecent } from '../src/run.ts'
import { memoryDb } from './pg.ts'
import { capture, card, ist, ticks } from './seed.ts'

let q: Query
let close: () => Promise<void>

beforeAll(async () => {
  ;({ q, close } = await memoryDb())
  await migrate(q)
})
afterAll(() => close())

const TABLES = [
  'ticks',
  'coverage',
  'cards',
  'captures',
  'episodes',
  'days',
  'weeks',
  'projects',
  'project_rules',
  'entities',
  'entity_aliases',
  'mentions',
  'commitments',
  'commitment_events',
]
beforeEach(async () => {
  for (const t of TABLES) await q(`DELETE FROM ${t}`)
})

const D1 = '2026-12-16'
const D2 = '2026-12-17'
const NOW = new Date(ist(D2, '23:00'))

async function seed() {
  await upsertRows(q, 'ticks', [
    ...ticks(D1, '10:00', 10),
    ...ticks(D1, '11:00', 5, { state: 'idle' }, 'i'),
    ...ticks(D1, '03:50', 10, {}, 'late'),
    ...ticks(D2, '09:00', 10, { fg_app: 'chrome.exe', fg_title: 'Docs' }),
  ])
  await upsertRows(q, 'cards', [
    card('c1', ist(D1, '10:00'), ist(D1, '10:20'), { project_guess: 'Atlas' }),
    card('c2', ist(D2, '09:00'), ist(D2, '09:20'), {
      category: 'Meeting',
      title: 'Standup',
      project_guess: 'Atlas',
    }),
    card('c3', ist(D2, '09:20'), ist(D2, '09:40'), { project_guess: 'Atlas' }),
  ])
  await upsertRows(q, 'captures', [
    capture('f1', ist(D1, '10:02'), {
      urls: ['https://github.com/acme/app?x=1'],
      people: ['Asha'],
      promises: [
        {
          text: 'send the doc',
          direction: 'i_owe',
          counterparty: 'Asha',
          due_text: 'tomorrow',
          quote: 'I will send the doc',
        },
      ],
    }),
    capture('f2', ist(D2, '09:05'), { people: ['Asha'], urls: ['https://github.com/acme/app'] }),
  ])
}

const snapshot = async () => ({
  episodes: await q('SELECT * FROM episodes ORDER BY id'),
  days: await q('SELECT * FROM days ORDER BY id'),
  weeks: await q('SELECT * FROM weeks ORDER BY id'),
  entities: await q('SELECT * FROM entities ORDER BY id'),
  mentions: await q('SELECT * FROM mentions ORDER BY id'),
  commitments: await q('SELECT * FROM commitments ORDER BY id'),
  projects: await q('SELECT * FROM projects ORDER BY id'),
})

describe('rebuild', () => {
  it('writes episodes, entities, commitments, days and weeks from the seeded rows', async () => {
    await seed()
    const out = await rebuild(q, ist(D1, '10:00'), ist(D2, '12:00'), NOW)
    expect(out).toMatchObject({ days: 2, weeks: 1, commitments: 1, projects: 1 })
    const eps = await q('SELECT id, kind, project_id FROM episodes ORDER BY start_ts')
    expect(eps.map((e) => e.kind)).toEqual(['other', 'focus', 'meeting'])
    const days = await q('SELECT id, digest FROM days ORDER BY id')
    expect(days.map((d) => d.id)).toEqual([D1, D2].sort())
    expect(await q("SELECT 1 FROM weeks WHERE id = '2026-W51'")).toHaveLength(1)
    expect(
      await q("SELECT 1 FROM commitment_events WHERE kind = 'opened' AND by = 'rule'"),
    ).toHaveLength(1)
  })

  it('splits the late-evening run at 04:00 IST and widens the range to whole logical days', async () => {
    await seed()
    await rebuild(q, ist(D1, '03:55'), ist(D1, '10:06'), NOW)
    const rows = await q('SELECT start_ts, end_ts FROM episodes ORDER BY start_ts')
    const edges = rows.map((r) => [
      (r.start_ts as Date).toISOString(),
      (r.end_ts as Date).toISOString(),
    ])
    expect(edges).toContainEqual([ist(D1, '03:50'), ist(D1, '04:00')])
    expect(edges).toContainEqual([ist(D1, '04:00'), ist(D1, '04:10')])
    expect(edges).toHaveLength(3)
    expect(edges.every(([s]) => (s as string) < ist(D2, '04:00'))).toBe(true)
  })

  it('gives identical rows when run twice over the same range', async () => {
    await seed()
    await rebuild(q, ist(D1, '04:00'), ist(D2, '12:00'), NOW)
    const first = await snapshot()
    await rebuild(q, ist(D1, '04:00'), ist(D2, '12:00'), NOW)
    expect(await snapshot()).toEqual(first)
  })

  it('replaces episodes only inside the range and removes the ones that disappeared', async () => {
    await seed()
    await rebuild(q, ist(D1, '04:00'), ist(D2, '12:00'), NOW)
    await q("UPDATE episodes SET title = 'kept' WHERE start_ts >= $1", [ist(D2, '04:00')])
    await q('DELETE FROM ticks WHERE ts >= $1 AND ts < $2', [ist(D1, '10:00'), ist(D1, '12:00')])
    await rebuild(q, ist(D1, '04:00'), ist(D1, '20:00'), NOW)
    expect(
      await q('SELECT 1 FROM episodes WHERE start_ts >= $1 AND start_ts < $2', [
        ist(D1, '10:00'),
        ist(D1, '12:00'),
      ]),
    ).toHaveLength(0)
    expect((await q("SELECT 1 FROM episodes WHERE title = 'kept'")).length).toBeGreaterThan(0)
  })

  it('keeps digests, owner status, first_seen and model-written titles', async () => {
    await seed()
    await rebuild(q, ist(D1, '04:00'), ist(D2, '12:00'), NOW)
    await q("UPDATE days SET digest = 'A good day', open_loops = '{x}' WHERE id = $1", [D1])
    await q("UPDATE commitments SET status = 'done'")
    await q("UPDATE entities SET first_seen = '2026-01-01T00:00:00Z' WHERE id = 'person:asha'")
    await q(
      "UPDATE episodes SET title = 'Model title', model = 'claude-sonnet-5-5' WHERE start_ts = $1",
      [ist(D1, '10:00')],
    )
    await rebuild(q, ist(D2, '04:00'), ist(D2, '12:00'), new Date(NOW.getTime() + 1000))
    await rebuild(q, ist(D1, '04:00'), ist(D1, '12:00'), new Date(NOW.getTime() + 2000))
    expect((await q('SELECT digest, open_loops FROM days WHERE id = $1', [D1]))[0]).toEqual({
      digest: 'A good day',
      open_loops: ['x'],
    })
    expect((await q('SELECT status FROM commitments'))[0]?.status).toBe('done')
    const seen = await q(
      "SELECT first_seen::text AS first_seen FROM entities WHERE id = 'person:asha'",
    )
    expect(seen[0]?.first_seen).toMatch(/^2026-01-01 00:00:00/)
    expect(
      (await q('SELECT title, model FROM episodes WHERE start_ts = $1', [ist(D1, '10:00')]))[0],
    ).toEqual({ title: 'Model title', model: 'claude-sonnet-5-5' })
  })

  it('keeps a project the nightly job assigned, even when the title is still code-made', async () => {
    await seed()
    await rebuild(q, ist(D1, '04:00'), ist(D2, '12:00'), NOW)
    const free = await q(
      'SELECT id FROM episodes WHERE project_id IS NULL AND start_ts < $1 LIMIT 1',
      [ist(D1, '23:00')],
    )
    const id = String(free[0]?.id)
    await q("UPDATE episodes SET project_id = 'p-nightly' WHERE id = $1", [id])
    await rebuild(q, ist(D1, '04:00'), ist(D1, '23:00'), new Date(NOW.getTime() + 1000))
    const row = await q('SELECT project_id, model FROM episodes WHERE id = $1', [id])
    expect(row[0]).toEqual({ project_id: 'p-nightly', model: 'code' })
  })

  it('keeps the cited ids of a digest that was written', async () => {
    await seed()
    await rebuild(q, ist(D1, '04:00'), ist(D2, '12:00'), NOW)
    await q("UPDATE days SET digest = 'A good day', source_ids = '{ep-1}' WHERE id = $1", [D1])
    await rebuild(q, ist(D1, '04:00'), ist(D1, '12:00'), new Date(NOW.getTime() + 1000))
    expect((await q('SELECT source_ids FROM days WHERE id = $1', [D1]))[0]?.source_ids).toEqual([
      'ep-1',
    ])
  })

  it('never writes more than 1440 minutes into a day', async () => {
    await seed()
    await rebuild(q, ist(D1, '04:00'), ist(D2, '12:00'), NOW)
    for (const row of await q('SELECT metrics FROM days')) {
      const m = row.metrics as Record<string, number>
      const used = (m.active_min ?? 0) + (m.idle_min ?? 0) + (m.unknown_min ?? 0)
      expect(m.window_min).toBeLessThanOrEqual(1440)
      expect(used).toBeLessThanOrEqual(1440)
    }
  })

  it('rejects an empty range', async () => {
    await expect(rebuild(q, ist(D1, '10:00'), ist(D1, '10:00'), NOW)).rejects.toThrow(RangeError)
  })
})

describe('rebuildRecent', () => {
  it('rebuilds today and yesterday only', async () => {
    await seed()
    await upsertRows(q, 'ticks', ticks('2026-12-10', '10:00', 4, {}, 'old'))
    const out = await rebuildRecent(q, NOW)
    expect(out.days).toBe(2)
    expect((await q('SELECT id FROM days ORDER BY id')).map((r) => r.id)).toEqual([D1, D2])
  })

  it('works on an empty database with the default offset', async () => {
    expect(await rebuildRecent(q, NOW)).toMatchObject({ episodes: 0, days: 2 })
  })
})
