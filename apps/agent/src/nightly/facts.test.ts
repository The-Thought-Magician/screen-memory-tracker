import type { Query } from '@smt/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DAY, deps, fake, NOW, nightlyDb, ok, seedDay, wipe } from '../../test/nightly.ts'
import { openRun } from './ask.ts'
import { facts } from './facts.ts'

let q: Query
let close: () => Promise<void>

beforeAll(async () => {
  ;({ q, close } = await nightlyDb())
})
afterAll(() => close())
beforeEach(() => wipe(q))

const FRAME = 'f-2026-12-18-0'
const fact = (over: Record<string, unknown> = {}) => ({
  kind: 'decision',
  text: 'Retries are capped at 5 attempts.',
  quote: 'retries are capped at 5 attempts',
  capture_id: FRAME,
  ...over,
})
async function seed(): Promise<void> {
  await seedDay(q, DAY, { episodes: 1 })
  await q(
    "UPDATE captures SET visible_text = 'Decision: retries are capped at 5 attempts per webhook.'",
  )
}
const stored = () =>
  q('SELECT id, kind, text, quote, capture_id, valid_from, model, source_ids FROM facts')

describe('facts', () => {
  it('stores a fact with its quote, source capture and valid_from = capture time', async () => {
    await seed()
    const f = fake(() => ok({ facts: [fact()] }))
    expect(await facts(await openRun(deps(q, f.claude), NOW), DAY)).toBeNull()
    const [row] = await stored()
    expect(row).toMatchObject({
      kind: 'decision',
      text: 'Retries are capped at 5 attempts.',
      quote: 'retries are capped at 5 attempts',
      capture_id: FRAME,
      model: 'claude-sonnet-5-5',
      source_ids: [FRAME],
    })
    expect(new Date(String(row?.valid_from)).toISOString()).toBe('2026-12-17T23:35:00.000Z')
  })

  it.each([
    [
      'a quote that is not verbatim',
      { quote: 'retries stop after five attempts' },
      'the quote is not in',
    ],
    ['an unknown capture', { capture_id: 'f-ghost' }, 'unknown capture id'],
    [
      'a number missing from the quote',
      { text: 'Retries are capped at 9 attempts.' },
      'numbers not in the quote: 9',
    ],
    ['a bad kind', { kind: 'gossip' }, 'kind must be one of'],
    ['a very short quote', { quote: 'retries' }, 'the quote is not in'],
    ['an empty fact', { text: ' ' }, 'text must be 1 to'],
  ])('rejects %s and retries with the problem', async (_, over, problem) => {
    await seed()
    const f = fake((_p, _s, n) => ok({ facts: n === 1 ? [fact(over)] : [] }))
    await facts(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts[1]).toContain(problem)
    expect(await stored()).toEqual([])
  })

  it('asks once per day, and a repeated fact text stays one row', async () => {
    await seed()
    const f = fake(() => ok({ facts: [fact(), fact()] }))
    await facts(await openRun(deps(q, f.claude), NOW), DAY)
    await facts(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts).toHaveLength(1)
    expect(await stored()).toHaveLength(1)
  })

  it('lists known facts so the model does not repeat them', async () => {
    await seed()
    const first = fake(() => ok({ facts: [fact()] }))
    await facts(await openRun(deps(q, first.claude), NOW), DAY)
    await seedDay(q, '2026-12-17', { episodes: 1 })
    const second = fake(() => ok({ facts: [] }))
    await facts(await openRun(deps(q, second.claude), NOW), '2026-12-17')
    expect(second.prompts[0]).toContain('Retries are capped at 5 attempts.')
  })

  it('skips a day with no usable captures', async () => {
    await seedDay(q, DAY, { episodes: 1 })
    await q("UPDATE captures SET capture_quality = 'junk'")
    const f = fake(() => ok({ facts: [] }))
    await facts(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts).toHaveLength(0)
  })
})
