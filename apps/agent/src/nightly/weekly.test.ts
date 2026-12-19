import type { Query } from '@smt/db'
import { upsertRows } from '@smt/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { deps, fake, lines, NOW, nightlyDb, ok, seedDay, wipe } from '../../test/nightly.ts'
import { openRun } from './ask.ts'
import { weekly } from './weekly.ts'

let q: Query
let close: () => Promise<void>

beforeAll(async () => {
  ;({ q, close } = await nightlyDb())
})
afterAll(() => close())
beforeEach(() => wipe(q))

const WEEK = '2026-W50'
const prov = {
  source_ids: [],
  prompt_version: 'v',
  model: 'code',
  built_at: '2026-12-14T00:00:00Z',
}

async function seed(): Promise<void> {
  const metrics = {
    active_min: 600,
    focus_min: 420,
    project_min: { 'p-pay': 300, unassigned: 100 },
  }
  await upsertRows(q, 'weeks', [
    { id: WEEK, start_day: '2026-12-07', metrics, deltas: {}, digest: null, ...prov },
  ])
  for (const day of ['2026-12-07', '2026-12-08']) {
    await seedDay(q, day, { episodes: 1 })
    await q('UPDATE days SET digest = $2 WHERE id = $1', [day, `Digest for ${day}`])
  }
  await upsertRows(q, 'projects', [
    {
      id: 'p-pay',
      name: 'Payments',
      aliases: [],
      repo_paths: [],
      ticket_prefixes: [],
      url_hosts: [],
      summary: 'Old summary',
      ...prov,
    },
  ])
  await q("UPDATE episodes SET project_id = 'p-pay'")
}
const answer = (over: Record<string, unknown> = {}) => ({
  lines: lines(3, '2026-12-07', 'A steady week of coding'),
  projects: [{ project_id: 'p-pay', summary: 'Webhook retries moved forward.', cites: ['p-pay'] }],
  ...over,
})
const week = async () =>
  (await q('SELECT digest, source_ids, model, prompt_version FROM weeks WHERE id = $1', [WEEK]))[0]

describe('weekly', () => {
  it('writes the week digest and one summary per active project', async () => {
    await seed()
    const f = fake(() => ok(answer()))
    const run = await openRun(deps(q, f.claude), NOW)
    expect(await weekly(run)).toBeNull()
    expect(await week()).toMatchObject({
      digest: 'A steady week of coding\nA steady week of coding\nA steady week of coding',
      model: 'claude-sonnet-5-5',
      prompt_version: 'nightly-weekly-v1',
    })
    expect((await q("SELECT summary FROM projects WHERE id = 'p-pay'"))[0]?.summary).toBe(
      'Webhook retries moved forward.',
    )
    const prompt = f.prompts[0] ?? ''
    expect(prompt).toContain('"focus_min_hm":"7h 0m"')
    expect(prompt).toContain('Digest for 2026-12-07')
    expect(prompt).toContain('"id":"p-pay"')
    expect(prompt).not.toContain('"id":"unassigned"')
    expect((await q('SELECT purpose FROM call_ledger'))[0]?.purpose).toBe('weekly')
  })

  it('writes once and not again, unless forced', async () => {
    await seed()
    const f = fake(() => ok(answer()))
    await weekly(await openRun(deps(q, f.claude), NOW))
    await weekly(await openRun(deps(q, f.claude), NOW))
    expect(f.prompts).toHaveLength(1)
    await weekly(await openRun(deps(q, f.claude, { force: true }), NOW))
    expect(f.prompts).toHaveLength(2)
  })

  it('uses the day metrics and notes days that have no digest', async () => {
    await seed()
    await q("UPDATE days SET digest = NULL WHERE id = '2026-12-08'")
    const f = fake(() => ok(answer()))
    await weekly(await openRun(deps(q, f.claude), NOW))
    expect(f.prompts[0]).toContain('no digest for this day')
    expect(f.prompts[0]).toContain('"active_min":120')
  })

  it('rejects numbers that are not in the metrics, unknown ids and unknown projects', async () => {
    await seed()
    const f = fake((_p, _s, n) =>
      ok(
        n === 1
          ? answer({
              lines: [
                { text: 'Coded 88 hours', cites: ['2026-12-07'] },
                { text: 'Two', cites: ['nope'] },
                { text: 'Three', cites: [] },
              ],
              projects: [{ project_id: 'p-ghost', summary: 'x', cites: ['p-pay'] }],
            })
          : answer(),
      ),
    )
    await weekly(await openRun(deps(q, f.claude), NOW))
    const feedback = f.prompts[1] ?? ''
    expect(feedback).toContain('numbers not in the metrics or titles: 88')
    expect(feedback).toContain('unknown ids nope')
    expect(feedback).toContain('cites no id')
    expect(feedback).toContain('p-ghost: not a project id')
    expect((await week())?.digest).toContain('steady week')
  })

  it('does nothing when the week has no row or no call is allowed', async () => {
    const f = fake(() => ok(answer()))
    expect(await weekly(await openRun(deps(q, f.claude), NOW))).toBeNull()
    await seed()
    expect(await weekly(await openRun(deps(q, f.claude, { dailyCap: 0 }), NOW))).toBe('capped')
    expect(f.prompts).toHaveLength(0)
  })
})
