import { migrate, type Query } from '@smt/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { memoryDb } from '../../../packages/db/test/pg.ts'
import { findCredential, listCredentials, saveCounter, saveCredential } from '../src/credentials.ts'
import { closePromise, listOpen } from '../src/promises.ts'
import {
  answerView,
  createQuestion,
  questionExists,
  resolveCited,
  storedAnswer,
} from '../src/questions.ts'
import { addCard } from './seed.ts'

let q: Query
let close: () => Promise<void>

beforeAll(async () => {
  ;({ q, close } = await memoryDb())
  await migrate(q)
})
afterAll(() => close())

async function addCommitment(id: string, text: string, status = 'open', due: string | null = null) {
  await q(
    `INSERT INTO commitments (id, text, direction, counterparty, due_text, due_ts, quote, capture_id,
       status, created_ts, prompt_version, model, built_at)
     VALUES ($1, $2, 'i_owe', 'Sam', 'Friday', $4, 'I will send it', 'cap', $3,
       '2026-12-10T00:00:00Z', 'v1', 'm', now())`,
    [id, text, status, due],
  )
}

describe('promises', () => {
  it('lists open promises by due date and hides closed ones', async () => {
    await addCommitment('p1', 'Send report', 'open', '2026-12-20T00:00:00Z')
    await addCommitment('p2', 'Call Sam', 'open', '2026-12-18T00:00:00Z')
    await addCommitment('p3', 'Old thing', 'done')
    await addCommitment('p4', 'No due date')
    expect((await listOpen(q)).map((p) => p.id)).toEqual(['p2', 'p1', 'p4'])
  })

  it('shows the latest event, and keeps a model-proposed done visible', async () => {
    await q(
      `INSERT INTO commitment_events (id, commitment_id, ts, kind, by)
       VALUES ('e1', 'p1', '2026-12-11T00:00:00Z', 'opened', 'rule'),
              ('e2', 'p1', '2026-12-12T00:00:00Z', 'done', 'model')`,
    )
    const p1 = (await listOpen(q)).find((p) => p.id === 'p1')
    expect(p1?.latest).toEqual({ kind: 'done', by: 'model', ts: '2026-12-12T00:00:00.000Z' })
    expect((await listOpen(q)).find((p) => p.id === 'p2')?.latest).toBeNull()
  })

  it('writes an owner event and then hides the promise', async () => {
    expect(
      await closePromise(q, 'p2', 'dropped', 'ev-owner', new Date('2026-12-13T00:00:00Z')),
    ).toBe(true)
    const rows = await q("SELECT kind, by, ts FROM commitment_events WHERE id = 'ev-owner'")
    expect(rows[0]).toMatchObject({ kind: 'dropped', by: 'owner' })
    expect((await listOpen(q)).map((p) => p.id)).toEqual(['p1', 'p4'])
  })

  it('marks a promise with no sign of life for 14 days as unconfirmed', async () => {
    await q(
      `INSERT INTO commitments (id, text, direction, quote, capture_id, status, created_ts,
         prompt_version, model, built_at)
       VALUES ('fresh', 'Fresh one', 'i_owe', 'q', 'cap', 'open', now(), 'v1', 'm', now()),
              ('stale', 'Stale one', 'i_owe', 'q', 'cap', 'open', '2020-01-01', 'v1', 'm', now())`,
    )
    const open = await listOpen(q)
    expect(open.find((p) => p.id === 'fresh')?.unconfirmed).toBe(false)
    expect(open.find((p) => p.id === 'stale')?.unconfirmed).toBe(true)
  })

  it('refuses an owner event for an unknown promise', async () => {
    expect(await closePromise(q, 'nope', 'done', 'ev-x', new Date())).toBe(false)
    expect(await q("SELECT 1 FROM commitment_events WHERE id = 'ev-x'")).toEqual([])
  })
})

describe('questions', () => {
  it('stores a question and finds it', async () => {
    await createQuestion(q, 'q1', 'what did I do?', '2026-12-16T10:00:00.000Z')
    expect(await questionExists(q, 'q1')).toBe(true)
    expect(await questionExists(q, 'q2')).toBe(false)
  })

  it('reads a stored answer with its cited rows resolved to times', async () => {
    await addCard(q, 'card1', '2026-12-16T05:00:00Z', '2026-12-16T05:30:00Z', 'Work', 'Write')
    await q(
      `INSERT INTO answers (id, question_id, answered_at, text, cited_ids, input_tokens, output_tokens,
         latency_ms, model, prompt_version)
       VALUES ('a1', 'q1', '2026-12-16T10:01:00Z', 'You wrote.', ARRAY['card1', 'ghost'], 1, 1, 1, 'm', 'v1')`,
    )
    expect(await storedAnswer(q, 'q1')).toEqual({
      status: 'done',
      text: 'You wrote.',
      cited: [{ id: 'card1', kind: 'card', ts: '2026-12-16T05:00:00.000Z' }],
      error: null,
    })
    expect(await storedAnswer(q, 'q2')).toBeNull()
    expect(await resolveCited(q, [])).toEqual([])
  })

  it('adds the logical day to each cited row and drops bad times', () => {
    const view = answerView({
      status: 'done',
      text: 't',
      cited: [
        { id: 'a', kind: 'card', ts: '2026-12-16T22:40:00.000Z' },
        { id: 'b', kind: 'card', ts: 'garbage' },
      ],
      error: null,
    })
    expect(view.cited.map((c) => c.day)).toEqual(['2026-12-17', null])
  })
})

describe('credentials', () => {
  it('saves, lists, finds and updates a credential', async () => {
    expect(await listCredentials(q)).toEqual([])
    await saveCredential(q, {
      id: 'cred1',
      public_key: 'AQID',
      counter: 0,
      transports: ['internal'],
    })
    expect(await listCredentials(q)).toEqual([
      { id: 'cred1', public_key: 'AQID', counter: 0, transports: ['internal'] },
    ])
    await saveCounter(q, 'cred1', 7)
    expect((await findCredential(q, 'cred1'))?.counter).toBe(7)
    expect(await findCredential(q, 'other')).toBeNull()
  })
})
