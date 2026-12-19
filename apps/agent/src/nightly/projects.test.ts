import type { Query } from '@smt/db'
import { upsertRows } from '@smt/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { deps, fake, NOW, nightlyDb, ok, seedDay, wipe } from '../../test/nightly.ts'
import { openRun } from './ask.ts'
import { nameKey, projects } from './projects.ts'

let q: Query
let close: () => Promise<void>

beforeAll(async () => {
  ;({ q, close } = await nightlyDb())
})
afterAll(() => close())
beforeEach(() => wipe(q))

const D1 = '2026-12-16'
const D2 = '2026-12-17'
const D3 = '2026-12-18'
const prov = {
  source_ids: [],
  prompt_version: 'v',
  model: 'code',
  built_at: '2026-12-19T00:00:00Z',
}
const project = (id: string, name: string, aliases: string[] = []) =>
  upsertRows(q, 'projects', [
    {
      id,
      name,
      aliases,
      repo_paths: [],
      ticket_prefixes: [],
      url_hosts: [],
      summary: null,
      ...prov,
    },
  ])
const assigned = async () =>
  Object.fromEntries(
    (await q('SELECT id, project_id FROM episodes ORDER BY id')).map((r) => [r.id, r.project_id]),
  )
const propose = (day: string, name: string) =>
  fake(() => ok({ assignments: [{ episode_id: `ep-${day}-0`, project_id: null, new_name: name }] }))

describe('nameKey', () => {
  it('lowercases and joins words with dashes', () => {
    expect(nameKey('  Payments  Service! ')).toBe('payments-service')
    expect(nameKey('!!!')).toBe('')
  })
})

describe('projects', () => {
  it('assigns an episode to an existing project at once', async () => {
    await seedDay(q, D3, { episodes: 1 })
    await project('p-payments', 'Payments')
    const f = fake(() =>
      ok({ assignments: [{ episode_id: `ep-${D3}-0`, project_id: 'p-payments', new_name: null }] }),
    )
    await projects(await openRun(deps(q, f.claude), NOW), D3)
    expect(await assigned()).toEqual({ [`ep-${D3}-0`]: 'p-payments' })
    expect(f.prompts[0]).toContain('Payments')
  })

  it('maps a proposed name that matches a project alias to that project', async () => {
    await seedDay(q, D3, { episodes: 1 })
    await project('p-payments', 'Payments', ['Pay Service'])
    const f = propose(D3, 'pay service')
    await projects(await openRun(deps(q, f.claude), NOW), D3)
    expect(await assigned()).toEqual({ [`ep-${D3}-0`]: 'p-payments' })
    expect(await q('SELECT 1 FROM project_proposals')).toEqual([])
  })

  it('creates a project only after 3 proposals for 3 different episodes, then files all three', async () => {
    for (const day of [D1, D2, D3]) await seedDay(q, day, { episodes: 1 })
    const later = (s: number) => new Date(NOW.getTime() + s * 1000)
    await projects(await openRun(deps(q, propose(D1, 'Invoice Bot').claude), later(1)), D1)
    await projects(await openRun(deps(q, propose(D2, 'Invoice Bot').claude), later(2)), D2)
    expect(await q('SELECT id FROM projects')).toEqual([])
    expect(Object.values(await assigned())).toEqual([null, null, null])
    const run = await openRun(deps(q, propose(D3, 'invoice bot').claude), later(3))
    await projects(run, D3)
    expect(await q('SELECT id, name FROM projects')).toEqual([
      { id: 'p-invoice-bot', name: 'invoice bot' },
    ])
    expect(Object.values(await assigned())).toEqual([
      'p-invoice-bot',
      'p-invoice-bot',
      'p-invoice-bot',
    ])
    expect(run.done).toContain('project p-invoice-bot created from 3 proposals')
  })

  it('counts one episode proposed twice only once', async () => {
    await seedDay(q, D3, { episodes: 1 })
    const f = fake(() =>
      ok({
        assignments: [
          { episode_id: `ep-${D3}-0`, project_id: null, new_name: 'Invoice Bot' },
          { episode_id: `ep-${D3}-0`, project_id: null, new_name: 'invoice bot' },
        ],
      }),
    )
    await projects(await openRun(deps(q, f.claude), NOW), D3)
    await q('DELETE FROM call_ledger')
    await projects(await openRun(deps(q, f.claude), NOW), D3)
    expect(await q('SELECT 1 FROM project_proposals')).toHaveLength(1)
    expect(await q('SELECT 1 FROM projects')).toHaveLength(0)
  })

  it('rejects unknown episodes and projects, both fields, and over-long names', async () => {
    await seedDay(q, D3, { episodes: 1 })
    const f = fake(() =>
      ok({
        assignments: [
          { episode_id: 'ep-ghost', project_id: null, new_name: null },
          { episode_id: `ep-${D3}-0`, project_id: 'p-ghost', new_name: null },
          { episode_id: `ep-${D3}-0`, project_id: 'p-x', new_name: 'Both' },
          { episode_id: `ep-${D3}-0`, project_id: null, new_name: 'n'.repeat(41) },
        ],
      }),
    )
    await project('p-x', 'X')
    await projects(await openRun(deps(q, f.claude), NOW), D3)
    const feedback = f.prompts[1] ?? ''
    expect(feedback).toContain('ep-ghost: not an episode id')
    expect(feedback).toContain('unknown project id p-ghost')
    expect(feedback).toContain('not both')
    expect(feedback).toContain('new_name must be 1 to 40')
  })

  it('leaves an episode alone when the model picks neither, and asks once per day', async () => {
    await seedDay(q, D3, { episodes: 1 })
    const f = fake(() =>
      ok({ assignments: [{ episode_id: `ep-${D3}-0`, project_id: null, new_name: null }] }),
    )
    await projects(await openRun(deps(q, f.claude), NOW), D3)
    await projects(await openRun(deps(q, f.claude), NOW), D3)
    expect(f.prompts).toHaveLength(1)
    expect(await assigned()).toEqual({ [`ep-${D3}-0`]: null })
  })

  it('skips short episodes and episodes that already have a project', async () => {
    await seedDay(q, D3, { episodes: 2 })
    await q('UPDATE episodes SET active_min = 3 WHERE id = $1', [`ep-${D3}-0`])
    await q("UPDATE episodes SET project_id = 'p-x' WHERE id = $1", [`ep-${D3}-1`])
    const f = fake(() => ok({ assignments: [] }))
    await projects(await openRun(deps(q, f.claude), NOW), D3)
    expect(f.prompts).toHaveLength(0)
  })
})
