import { type CallLedger, upsertRows } from '@smt/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { memoryDb, NOW, type Seeded } from '../../test/pg.ts'
import type { ClaudeCall, ClaudeResult } from '../claude.ts'
import { openStore } from '../store.ts'
import { DRAFT_MAX, draft, draftPrompt } from './draft.ts'

let db: Seeded
let prompt = ''
let result: ClaudeResult

const claude: ClaudeCall = async ({ content }) => {
  for (const block of content) if (block.type === 'text') prompt = block.text
  return result
}

const card = (id: string, start: string, frames: string[]) => ({
  id,
  batch_id: 'b',
  start_ts: start,
  end_ts: new Date(Date.parse(start) + 900_000).toISOString(),
  category: 'Coding',
  title: `Title ${id}`,
  summary: `Summary of ${id}`,
  detail: '',
  apps: [],
  project_guess: null,
  frame_ids: frames,
  source_ids: [],
  prompt_version: 'v1',
  model: 'm',
  built_at: '2026-12-18T00:00:00Z',
})

beforeAll(async () => {
  db = await memoryDb(false)
  await upsertRows(db.q, 'cards', [
    card('old', '2026-12-01T05:00:00Z', ['fold']),
    card('c1', '2026-12-16T05:00:00Z', ['f1', 'f2']),
    card('c2', '2026-12-18T05:00:00Z', ['f3']),
  ])
})
afterAll(() => db.close())

const out = (questions: unknown[]): ClaudeResult => ({
  ok: true,
  output: { questions },
  usage: { input_tokens: 800, output_tokens: 90 },
  duration_ms: 3000,
})

describe('draft', () => {
  it('stores validated questions as drafts, with only known capture ids', async () => {
    const store = openStore(':memory:')
    result = out([
      {
        question: 'What error did I see in the webhook?',
        answer: 'A reset.',
        capture_ids: ['f1', 'nope'],
      },
      { question: 'Which page did I read?', answer: 'Docs.', capture_ids: ['f3'] },
      { question: 'What is this?', answer: 'x', capture_ids: ['unknown'] },
      { question: 'What error did I see in the webhook?', answer: 'dup', capture_ids: ['f2'] },
    ])
    const res = await draft({
      store,
      now: () => NOW,
      newId: () => 'l1',
      claude,
      reader: db.q,
      writer: db.q,
    })
    expect(res).toEqual({ ok: true, drafted: 2 })
    const rows = await db.q('SELECT * FROM eval_questions ORDER BY text')
    expect(rows).toMatchObject([
      {
        text: 'What error did I see in the webhook?',
        type: 'content',
        source: 'claude',
        status: 'draft',
        gold_kind: 'ids',
        gold: { ids: ['f1'], need: 1, answer: 'A reset.' },
      },
      { text: 'Which page did I read?', gold: { ids: ['f3'], need: 1, answer: 'Docs.' } },
    ])
    expect(rows.map((r) => new Date(r.asked_at as Date).toISOString())).toEqual([
      '2026-12-17T00:30:00.000Z',
      '2026-12-19T00:30:00.000Z',
    ])
    const ledger = store.logged<CallLedger>(
      'call_ledger',
      'ts',
      '2026-12-01T00:00:00Z',
      '2027-01-01T00:00:00Z',
    )
    expect(ledger).toMatchObject([{ purpose: 'weekly', ok: true, input_tokens: 800 }])
    store.close()
  })

  it('shows the model only the last 7 days of cards', () => {
    expect(prompt).toContain('Title c1')
    expect(prompt).toContain('Title c2')
    expect(prompt).not.toContain('Title old')
    expect(prompt).toContain(`up to ${DRAFT_MAX} questions`)
  })

  it('keeps at most 15 questions', async () => {
    const store = openStore(':memory:')
    result = out(
      Array.from({ length: 20 }, (_, i) => ({
        question: `Q${i}?`,
        answer: 'a',
        capture_ids: ['f1'],
      })),
    )
    const res = await draft({
      store,
      now: () => NOW,
      newId: () => 'l2',
      claude,
      reader: db.q,
      writer: db.q,
    })
    expect(res).toEqual({ ok: true, drafted: DRAFT_MAX })
    store.close()
  })

  it('reports a failed call and logs it', async () => {
    const store = openStore(':memory:')
    result = {
      ok: false,
      kind: 'rate_limit',
      message: 'usage limit',
      usage: { input_tokens: 0, output_tokens: 0 },
      duration_ms: 5,
    }
    const res = await draft({
      store,
      now: () => NOW,
      newId: () => 'l3',
      claude,
      reader: db.q,
      writer: db.q,
    })
    expect(res).toEqual({ ok: false, message: 'usage limit' })
    expect(store.latest<CallLedger>('call_ledger')).toMatchObject({
      ok: false,
      error: 'rate_limit: usage limit',
    })
    store.close()
  })

  it('does nothing when there are no cards', async () => {
    const empty = await memoryDb(false)
    const store = openStore(':memory:')
    const res = await draft({
      store,
      now: () => NOW,
      newId: () => 'l4',
      claude,
      reader: empty.q,
      writer: empty.q,
    })
    expect(res).toEqual({ ok: true, drafted: 0 })
    await empty.close()
    store.close()
  })

  it('builds the prompt from card lines', () => {
    expect(
      draftPrompt([
        { id: 'c', start_ts: '2026-12-17T05:00:00Z', title: 'T', summary: 'S', frames: ['f'] },
      ]),
    ).toContain('"capture_ids":["f"]')
  })
})
