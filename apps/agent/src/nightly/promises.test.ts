import { type Query, upsertRows } from '@smt/db'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  DAY,
  deps,
  fake,
  NOW,
  nightlyDb,
  ok,
  seedDay,
  seedPromise,
  wipe,
} from '../../test/nightly.ts'
import { openRun } from './ask.ts'
import { promises } from './promises.ts'

let q: Query
let close: () => Promise<void>

beforeAll(async () => {
  ;({ q, close } = await nightlyDb())
})
afterAll(() => close())
beforeEach(() => wipe(q))

const EARLIER = '2026-12-16T06:00:00Z'
const EVIDENCE = 'f-2026-12-18-0'
const none = { merges: [], done: [] }

// k-old is an older open promise; k-new was found on DAY, so it can be merged away.
async function seed(): Promise<void> {
  await seedDay(q, DAY)
  await q(
    "UPDATE captures SET visible_text = 'Sent the invoice to Priya by email just now' WHERE frame_id = $1",
    [EVIDENCE],
  )
  await seedPromise(q, 'k-old', { created_ts: EARLIER })
  await seedPromise(q, 'k-new', { text: 'Invoice Priya', capture_id: 'f-origin-2' })
}
const status = async (id: string) =>
  (await q('SELECT status FROM commitments WHERE id = $1', [id]))[0]?.status
const events = () =>
  q('SELECT id, kind, by, evidence_capture_id FROM commitment_events ORDER BY id')

describe('merges', () => {
  it('supersedes the new duplicate in code and records a model event', async () => {
    await seed()
    const f = fake(() => ok({ merges: [{ keep_id: 'k-old', drop_id: 'k-new' }], done: [] }))
    const run = await openRun(deps(q, f.claude), NOW)
    expect(await promises(run, DAY)).toBeNull()
    expect(await status('k-new')).toBe('superseded')
    expect(await status('k-old')).toBe('open')
    expect(await events()).toEqual([
      { id: 'k-new:superseded:model', kind: 'superseded', by: 'model', evidence_capture_id: null },
    ])
  })

  it('rejects merges that drop an old promise, use unknown ids, or join different directions', async () => {
    await seed()
    await seedPromise(q, 'k-owed', { direction: 'owed_to_me', capture_id: 'f-origin-3' })
    const f = fake(() =>
      ok({
        merges: [
          { keep_id: 'k-new', drop_id: 'k-old' },
          { keep_id: 'k-ghost', drop_id: 'k-new' },
          { keep_id: 'k-old', drop_id: 'k-owed' },
          { keep_id: 'k-new', drop_id: 'k-new' },
        ],
        done: [],
      }),
    )
    await promises(await openRun(deps(q, f.claude), NOW), DAY)
    const feedback = f.prompts[1] ?? ''
    expect(feedback).toContain('k-old is not a NEW promise')
    expect(feedback).toContain('unknown id')
    expect(feedback).toContain('different direction')
    expect(feedback).toContain('cannot absorb itself')
    expect(await status('k-new')).toBe('open')
  })
})

describe('done proposals', () => {
  const done = (over: Record<string, unknown> = {}) => ({
    merges: [],
    done: [
      {
        commitment_id: 'k-old',
        evidence_capture_id: EVIDENCE,
        evidence_quote: 'sent the invoice to priya by email',
        ...over,
      },
    ],
  })

  it('writes a model done event with the evidence and leaves the status open', async () => {
    await seed()
    const f = fake(() => ok(done()))
    const run = await openRun(deps(q, f.claude), NOW)
    await promises(run, DAY)
    expect(await events()).toEqual([
      { id: 'k-old:done:model', kind: 'done', by: 'model', evidence_capture_id: EVIDENCE },
    ])
    expect(await status('k-old')).toBe('open')
    expect(f.prompts[0]).toContain('Sent the invoice to Priya')
  })

  it.each([
    [
      'a quote that is not in the capture',
      { evidence_quote: 'invoice was paid in full' },
      'the quote is not in',
    ],
    ['an unknown capture id', { evidence_capture_id: 'f-ghost' }, 'unknown capture id'],
    ['an unknown promise id', { commitment_id: 'k-ghost' }, 'unknown promise id'],
    [
      'the capture the promise came from',
      { evidence_capture_id: 'f-origin' },
      'unknown capture id',
    ],
  ])('rejects %s', async (_, over, problem) => {
    await seed()
    const f = fake(() => ok(done(over)))
    await promises(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts[1]).toContain(problem)
    expect(await events()).toEqual([])
  })

  it('rejects evidence from the capture the promise was first seen in', async () => {
    await seed()
    await q("UPDATE commitments SET capture_id = $1 WHERE id = 'k-old'", [EVIDENCE])
    const f = fake(() => ok(done()))
    await promises(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts[1]).toContain('the capture the promise came from is not evidence')
  })

  it('rejects evidence that is older than the promise', async () => {
    await seed()
    await q("UPDATE commitments SET created_ts = '2026-12-18T20:00:00Z' WHERE id = 'k-old'")
    const f = fake(() => ok(done()))
    await promises(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts[1]).toContain('evidence is older than the promise')
  })

  it('does not propose done again for a promise that already has a model proposal', async () => {
    await seed()
    await upsertRows(q, 'commitment_events', [
      {
        id: 'k-old:done:model',
        commitment_id: 'k-old',
        ts: NOW.toISOString(),
        kind: 'done',
        evidence_capture_id: EVIDENCE,
        by: 'model',
      },
    ])
    await q("UPDATE commitments SET status = 'superseded' WHERE id = 'k-new'")
    const f = fake(() => ok(none))
    await promises(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts).toHaveLength(0)
  })

  it('leaves owner-closed promises out of the input', async () => {
    await seed()
    await upsertRows(q, 'commitment_events', [
      {
        id: 'k-old:done:owner',
        commitment_id: 'k-old',
        ts: NOW.toISOString(),
        kind: 'done',
        evidence_capture_id: null,
        by: 'owner',
      },
    ])
    const f = fake(() => ok(none))
    await promises(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts[0]).not.toContain('"id":"k-old"')
  })
})

describe('idempotence and skipping', () => {
  it('asks once per day', async () => {
    await seed()
    const f = fake(() => ok(none))
    await promises(await openRun(deps(q, f.claude), NOW), DAY)
    await promises(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts).toHaveLength(1)
  })

  it('makes no call when there is nothing to reconcile', async () => {
    await seedDay(q, DAY)
    const f = fake(() => ok(none))
    await promises(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts).toHaveLength(0)
  })

  it('makes no call for a lone promise with no capture that mentions it', async () => {
    await seedDay(q, DAY)
    await seedPromise(q, 'k-lone', { text: 'Renew passport' })
    const f = fake(() => ok(none))
    await promises(await openRun(deps(q, f.claude), NOW), DAY)
    expect(f.prompts).toHaveLength(0)
  })
})

describe('unconfirmed view', () => {
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
  const shown = async () =>
    Object.fromEntries(
      (await q('SELECT id, shown_status FROM commitments_view ORDER BY id')).map((r) => [
        r.id,
        r.shown_status,
      ]),
    )

  it('shows open promises with no event for 14 days as unconfirmed and never closes them', async () => {
    await seedPromise(q, 'k-stale', { created_ts: ago(20) })
    await seedPromise(q, 'k-fresh', { created_ts: ago(3) })
    await seedPromise(q, 'k-touched', { created_ts: ago(20) })
    await seedPromise(q, 'k-done', { created_ts: ago(20), status: 'done' })
    await upsertRows(q, 'commitment_events', [
      {
        id: 'e1',
        commitment_id: 'k-touched',
        ts: ago(2),
        kind: 'snoozed',
        evidence_capture_id: null,
        by: 'owner',
      },
    ])
    expect(await shown()).toEqual({
      'k-done': 'done',
      'k-fresh': 'open',
      'k-stale': 'unconfirmed',
      'k-touched': 'open',
    })
    expect(await status('k-stale')).toBe('open')
  })

  it('lets an owner done or dropped event win over the 14-day rule', async () => {
    await seedPromise(q, 'k-owner-done', { created_ts: ago(20) })
    await seedPromise(q, 'k-owner-dropped', { created_ts: ago(20) })
    await upsertRows(q, 'commitment_events', [
      {
        id: 'e3',
        commitment_id: 'k-owner-done',
        ts: ago(15),
        kind: 'done',
        evidence_capture_id: null,
        by: 'owner',
      },
      {
        id: 'e4',
        commitment_id: 'k-owner-dropped',
        ts: ago(15),
        kind: 'dropped',
        evidence_capture_id: null,
        by: 'owner',
      },
    ])
    expect(await shown()).toEqual({ 'k-owner-done': 'done', 'k-owner-dropped': 'dropped' })
  })

  it('counts the opened event, not only the creation time', async () => {
    await seedPromise(q, 'k-a', { created_ts: ago(20) })
    await upsertRows(q, 'commitment_events', [
      {
        id: 'e2',
        commitment_id: 'k-a',
        ts: ago(13),
        kind: 'opened',
        evidence_capture_id: null,
        by: 'rule',
      },
    ])
    expect((await shown())['k-a']).toBe('open')
  })
})
