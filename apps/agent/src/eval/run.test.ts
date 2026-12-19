import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { type Answer, type EvalQuestion, upsertRows } from '@smt/db'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { memoryDb, NOW, type Seeded } from '../../test/pg.ts'
import type { Asked, Outcome } from '../answer.ts'
import { openStore, type Store } from '../store.ts'
import { type Answerer, capFromEnv, expand, runEval } from './run.ts'

const scratch = new URL('../../../../.scratch/', import.meta.url).pathname
const AT = '2026-12-18T00:00:00.000Z'

const question = (id: string, fields: Partial<EvalQuestion>): EvalQuestion =>
  ({
    id,
    text: `question ${id}`,
    type: 'count',
    asked_at: AT,
    source: 'sql',
    status: 'accepted',
    created_at: AT,
    gold_kind: 'number',
    gold: { value: 3 },
    ...fields,
  }) as EvalQuestion

let db: Seeded
let dir = ''
let store: Store
let asked: [string, Asked][]
let ids = 0
let reply: (variant: string, q: Asked) => Outcome

beforeAll(async () => {
  db = await memoryDb()
  await upsertRows(db.q, 'eval_questions', [
    question('n1', { gold_kind: 'number', gold: { value: 3 } }),
    question('i1', { type: 'content', gold_kind: 'ids', gold: { ids: ['f1'], need: 1 } }),
    question('t1', { type: 'content', gold_kind: 'text', gold: { answer: 'x' } }),
    question('d1', { status: 'draft' }),
    question('r1', { status: 'rejected' }),
  ])
})
afterAll(() => db.close())
beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'evalrun-'))
  store = openStore(join(dir, 'agent.db'))
  asked = []
  ids = 0
  await db.q('DELETE FROM eval_results')
  await db.q('DELETE FROM eval_runs')
  reply = (variant, q) => ok(q, `Three meetings (${variant}).`, ['e1'])
})
afterEach(async () => {
  store.close()
  await rm(dir, { recursive: true, force: true })
})

function ok(q: Asked, text: string, cited: string[], dropped: string[] = []): Outcome {
  const row: Answer = {
    id: `a-${q.id}`,
    question_id: q.id,
    answered_at: AT,
    text,
    plan: { dropped },
    tool_calls: [{ name: 'search' }],
    cited_ids: cited,
    input_tokens: 1000,
    output_tokens: 50,
    latency_ms: 1200,
    rating: null,
    model: 'm',
    prompt_version: 'v',
  }
  return { ok: true, text, cited: [], row }
}

const answer: Answerer = async (variant, q) => {
  asked.push([variant, q])
  const outcome = reply(variant, q)
  if (outcome.ok) {
    store.enqueue('call_ledger', { id: `l${ids++}`, ts: NOW.toISOString(), purpose: 'eval' })
  }
  return outcome
}

const deps = (cap = 60) => ({
  store,
  now: () => NOW,
  newId: () => `id${++ids}`,
  writer: db.q,
  answer,
  cap,
})
const BOTH = { variants: ['b0', 'full'] as ('b0' | 'full')[], limit: 60, runId: undefined }

const results = async () =>
  (await db.q('SELECT * FROM eval_results ORDER BY question_id, variant')) as Record<
    string,
    unknown
  >[]

describe('runEval', () => {
  it('answers accepted questions as of their asked_at and writes graded results', async () => {
    const out = await runEval(deps(), BOTH)
    expect(out).toMatchObject({ answered: 6, failed: 0, remaining: 0, stopped: null })
    expect(asked.every(([, q]) => q.asked_at === AT)).toBe(true)
    expect(new Set(asked.map(([, q]) => q.id))).toEqual(new Set(['n1', 'i1', 't1']))
    const rows = await results()
    const pick = (q: string, v: string) => rows.find((r) => r.question_id === q && r.variant === v)
    expect(pick('n1', 'b0')).toMatchObject({ correct: true, score: 1, grader: 'code', turns: 2 })
    expect(pick('i1', 'full')).toMatchObject({ correct: true, grader: 'code' })
    expect(pick('t1', 'full')).toMatchObject({ correct: null, score: null, grader: 'none' })
    expect(pick('n1', 'b0')).toMatchObject({ input_tokens: 1000, dropped: 0, latency_ms: 1200 })
  })

  it('creates a run row and grades dropped citations and wrong answers', async () => {
    reply = (_, q) => ok(q, 'Seven.', ['zz'], ['zz: no such row', 'yy: no such row'])
    const out = await runEval(deps(), { ...BOTH, variants: ['b0'] })
    const run = await db.q('SELECT variants FROM eval_runs WHERE id = $1', [out.run_id])
    expect(run).toEqual([{ variants: ['b0'] }])
    const row = (await results()).find((r) => r.question_id === 'n1')
    expect(row).toMatchObject({ correct: false, dropped: 2, cited_ids: ['zz'] })
  })

  it('grades the model text, not the notes appended to it', async () => {
    reply = (_, q) =>
      ok(
        q,
        'Seven.\n\nNumbers not found in the tool output: 3.\n\nRemoved 1 citation(s) that could not be verified.',
        [],
      )
    await runEval(deps(), { ...BOTH, variants: ['b0'] })
    expect((await results()).find((r) => r.question_id === 'n1')).toMatchObject({ correct: false })
  })

  it('continues a run without answering a pair twice', async () => {
    const first = await runEval(deps(), { ...BOTH, limit: 2 })
    expect(first).toMatchObject({ answered: 2, remaining: 4, stopped: 'limit' })
    asked.length = 0
    const next = await runEval(deps(), { ...BOTH, runId: first.run_id })
    expect(next).toMatchObject({ answered: 4, remaining: 0, run_id: first.run_id })
    expect(await results()).toHaveLength(6)
  })

  it('stops at the nightly cap, counting eval calls already in the ledger', async () => {
    store.enqueue('call_ledger', { id: 'old', ts: NOW.toISOString(), purpose: 'eval' })
    store.enqueue('call_ledger', { id: 'q', ts: NOW.toISOString(), purpose: 'question' })
    const out = await runEval(deps(3), BOTH)
    expect(out).toMatchObject({ answered: 2, stopped: 'cap', remaining: 4 })
  })

  it('stops when the usage limit is reached and counts other failures', async () => {
    reply = (_, q) =>
      q.id === 'i1'
        ? { ok: false, message: 'The answer failed: boom' }
        : q.id === 't1'
          ? { ok: false, message: 'The Claude usage limit is reached. Try again later.' }
          : ok(q, 'Three.', [])
    const out = await runEval(deps(), { ...BOTH, variants: ['full'] })
    expect(out).toMatchObject({ answered: 1, failed: 2, stopped: 'usage' })
    const rows = await results()
    expect(rows.map((r) => [r.question_id, r.correct])).toEqual([
      ['i1', false],
      ['n1', true],
    ])
    expect(rows[0]).toMatchObject({
      answer_text: 'The answer failed: boom',
      turns: 0,
      grader: 'code',
    })
  })
})

describe('expand and capFromEnv', () => {
  it('lets a cited episode stand for its captures and a card for its frames', async () => {
    await upsertRows(db.q, 'cards', [
      {
        id: 'cf',
        batch_id: 'b',
        start_ts: AT,
        end_ts: AT,
        category: 'x',
        title: 't',
        summary: 's',
        detail: '',
        apps: [],
        project_guess: null,
        frame_ids: ['fz'],
        source_ids: [],
        prompt_version: 'v',
        model: 'm',
        built_at: AT,
      },
    ])
    await upsertRows(db.q, 'episodes', [
      {
        id: 'broad',
        start_ts: AT,
        end_ts: AT,
        active_min: 1,
        wall_min: 1,
        key: 'k',
        kind: 'work',
        capture_ids: Array.from({ length: 9 }, (_, i) => `bx${i}`),
        interruptions: 0,
        project_id: null,
        title: 't',
        summary: 's',
        retrieval_text: 'r',
        source_ids: [],
        prompt_version: 'v',
        model: 'm',
        built_at: AT,
      },
    ])
    expect(await expand(db.q, ['broad'])).toEqual(new Set(['broad']))
    expect(await expand(db.q, ['e1', 'cf', 'other'])).toEqual(
      new Set(['e1', 'f1', 'cf', 'fz', 'other']),
    )
    expect(await expand(db.q, [])).toEqual(new Set())
  })

  it('reads the cap from SMT_EVAL_CAP and defaults to 60', () => {
    expect(capFromEnv({})).toBe(60)
    expect(capFromEnv({ SMT_EVAL_CAP: '25' })).toBe(25)
    expect(capFromEnv({ SMT_EVAL_CAP: 'x' })).toBe(60)
  })
})
