import type { Query } from '@smt/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  DAY,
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
import { openRun } from './ask.ts'
import { digest, shownMetrics } from './digest.ts'

let q: Query
let close: () => Promise<void>

beforeAll(async () => {
  ;({ q, close } = await nightlyDb())
})
afterAll(() => close())
beforeEach(() => wipe(q))

const row = async () =>
  (
    await q(
      'SELECT digest, open_loops, source_ids, model, prompt_version FROM days WHERE id = $1',
      [DAY],
    )
  )[0]
const answer = (prompt: string, over: Record<string, unknown> = {}) => ({
  lines: lines(5, idsIn(prompt, 'ep-')[0] ?? ''),
  open_loops: [],
  ...over,
})

describe('shownMetrics', () => {
  it('adds an hours string next to every minutes metric', () => {
    expect(shownMetrics({ focus_min: 90, context_switches: 4 })).toEqual({
      focus_min: 90,
      focus_min_hm: '1h 30m',
      context_switches: 4,
    })
  })
})

describe('digest', () => {
  it('writes the digest, open loops, cited ids, model and prompt version', async () => {
    await seedDay(q, DAY, { episodes: 2 })
    await seedPromise(q, 'cm-1')
    const f = fake((p) =>
      ok(answer(p, { open_loops: [{ text: 'Send the invoice to Priya', commitment_id: 'cm-1' }] })),
    )
    const run = await openRun(deps(q, f.claude), NOW)
    expect(await digest(run, DAY)).toBeNull()
    const out = await row()
    expect(out?.digest).toBe(Array(5).fill('Worked on the webhook retry handler').join('\n'))
    expect(out?.open_loops).toEqual(['Send the invoice to Priya'])
    expect(out?.source_ids).toEqual([`ep-${DAY}-0`, 'cm-1'])
    expect(out).toMatchObject({ model: 'claude-sonnet-5-5', prompt_version: 'nightly-digest-v1' })
    expect(f.prompts[0]).toContain('"focus_min_hm":"1h 30m"')
    expect(f.prompts[0]).toContain('Send the invoice to Priya')
  })

  it('never regenerates a digest that exists unless forced', async () => {
    await seedDay(q, DAY)
    const f = fake((p) => ok(answer(p)))
    await digest(await openRun(deps(q, f.claude), NOW), DAY)
    await digest(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts).toHaveLength(1)
    const again = fake((p) =>
      ok(answer(p, { lines: lines(6, idsIn(p, 'ep-')[0] ?? '', 'Second version') })),
    )
    await digest(await openRun(deps(q, again.claude, { force: true }), NOW), DAY)
    expect(again.prompts).toHaveLength(1)
    expect((await row())?.digest).toContain('Second version')
  })

  it('rejects numbers that are not in the metrics, then retries with the problem', async () => {
    await seedDay(q, DAY)
    const f = fake((p, _, n) =>
      ok(
        n === 1
          ? answer(p, { lines: lines(5, idsIn(p, 'ep-')[0] ?? '', 'Coded for 7 hours') })
          : answer(p),
      ),
    )
    await digest(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts[1]).toContain('numbers not in the metrics or titles: 7')
    expect((await row())?.digest).not.toContain('7 hours')
  })

  it('accepts numbers copied from the metrics', async () => {
    await seedDay(q, DAY)
    const f = fake((p) =>
      ok(
        answer(p, {
          lines: lines(5, idsIn(p, 'ep-')[0] ?? '', 'Focus time was 90 minutes, 1h 30m in all'),
        }),
      ),
    )
    await digest(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts).toHaveLength(1)
    expect((await row())?.digest).toContain('90 minutes')
  })

  it('rejects unknown cited ids, lines without a cite and a wrong line count', async () => {
    await seedDay(q, DAY)
    const f = fake((_, __, n) =>
      ok(
        n === 1
          ? {
              lines: [
                { text: 'One line', cites: ['ep-ghost'] },
                { text: 'Two', cites: [] },
              ],
              open_loops: [],
            }
          : { lines: lines(5, `ep-${DAY}-0`), open_loops: [] },
      ),
    )
    await digest(await openRun(deps(q, f.claude), NOW), DAY)
    const feedback = f.prompts[1] ?? ''
    expect(feedback).toContain('write 5 to 10 lines, not 2')
    expect(feedback).toContain('unknown ids ep-ghost')
    expect(feedback).toContain('line 2: cites no id')
  })

  it('rejects an open loop for an unknown commitment', async () => {
    await seedDay(q, DAY)
    const f = fake((p) =>
      ok(answer(p, { open_loops: [{ text: 'Do a thing', commitment_id: 'cm-ghost' }] })),
    )
    await digest(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts[1]).toContain('unknown commitment id cm-ghost')
    expect((await row())?.digest).toBeNull()
  })

  it('writes a plain digest without a call when nothing was recorded', async () => {
    await seedDay(q, DAY, { episodes: 0 })
    const f = fake((p) => ok(answer(p)))
    await digest(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts).toHaveLength(0)
    expect(await row()).toMatchObject({
      digest: 'No activity was recorded on this day.',
      model: 'code',
    })
  })

  it('does nothing for a day without a metrics row', async () => {
    const f = fake((p) => ok(answer(p)))
    expect(await digest(await openRun(deps(q, f.claude), NOW), '2026-12-10')).toBeNull()
    expect(f.prompts).toHaveLength(0)
  })

  it('keeps the longest episodes when the input is over budget', async () => {
    await seedDay(q, DAY, { episodes: 2 })
    await q("UPDATE episodes SET summary = repeat('word ', 60), title = repeat('t', 100)")
    const many = Array.from(
      { length: 600 },
      (_, i) =>
        `('ep-extra-${i}', now(), now(), ${(i % 20) + 1}, 1, 'k', 'focus', '{}', 0, NULL, 'T', 'S', 'r', '{}', 'v', 'code', now())`,
    ).join(',')
    await q(
      `INSERT INTO episodes (id, start_ts, end_ts, active_min, wall_min, key, kind, capture_ids, interruptions, project_id, title, summary, retrieval_text, source_ids, prompt_version, model, built_at) VALUES ${many}`,
    )
    await q(
      "UPDATE episodes SET start_ts = '2026-12-17T23:00:00Z', end_ts = '2026-12-17T23:20:00Z' WHERE id LIKE 'ep-extra-%'",
    )
    await q("UPDATE episodes SET summary = repeat('long summary ', 25) WHERE id LIKE 'ep-extra-%'")
    const f = fake((p) => ok(answer(p)))
    await digest(await openRun(deps(q, f.claude), NOW), DAY)
    expect(/\d+ shortest episodes were left out/.test(f.prompts[0] ?? '')).toBe(true)
  })
})
