import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { migrate } from '../src/migrate.ts'
import type { Query } from '../src/query.ts'
import type {
  Batch,
  CallLedger,
  Capture,
  Card,
  Coverage,
  Day,
  EvalQuestion,
  EvalResult,
  EvalRun,
  Tick,
} from '../src/rows.ts'
import { type TableName, upsertRows } from '../src/upsert.ts'
import { memoryDb } from './pg.ts'

let q: Query
let close: () => Promise<void>

beforeAll(async () => {
  ;({ q, close } = await memoryDb())
  await migrate(q)
})
afterAll(() => close())

const tick = (id: string, over: Partial<Tick> = {}): Tick => ({
  id,
  ts: '2026-12-16T08:35:00.000Z',
  tz_offset_min: 330,
  state: 'active',
  idle_sec: 4,
  fg_monitor: 1,
  fg_app: 'Code.exe',
  fg_title: 'It\'s a "title", with {braces}',
  fg_url: null,
  changed: true,
  frame_ids: ['f,1', 'f"2'],
  ...over,
})

const capture = (frame_id: string, over: Partial<Capture> = {}): Capture => ({
  frame_id,
  batch_id: 'b1',
  ts: '2026-12-16T08:35:00.000Z',
  activity: 'coding',
  apps: ['Code'],
  documents: [],
  urls: ['https://x.test/a?b=1,2'],
  people: ['Asha'],
  queries: [],
  action_items: ['ship it'],
  visible_text: 'hello',
  retrieval_text: 'Wed 14:05 IST coding',
  keywords: ['code', 'edit'],
  capture_quality: 'good',
  confidence: 0.8,
  promises: [
    {
      text: 'send doc',
      direction: 'i_owe',
      counterparty: 'Asha',
      due_text: 'Fri',
      quote: 'I will send it',
    },
  ],
  ...over,
})

describe('upsertRows', () => {
  it('writes ticks and reads the same values back', async () => {
    const rows = [tick('t1'), tick('t2', { fg_title: null, fg_monitor: null })]
    expect(await upsertRows(q, 'ticks', rows)).toBe(2)
    const got = await q(
      'SELECT id, tz_offset_min, state, fg_monitor, fg_title, frame_ids, ts FROM ticks ORDER BY id',
    )
    expect(got[0]).toMatchObject({
      id: 't1',
      tz_offset_min: 330,
      fg_title: rows[0]?.fg_title,
      frame_ids: ['f,1', 'f"2'],
    })
    expect(new Date(String(got[0]?.ts)).toISOString()).toBe('2026-12-16T08:35:00.000Z')
    expect(got[1]).toMatchObject({ fg_title: null, fg_monitor: null })
  })

  it('keeps immutable rows on re-upsert', async () => {
    await upsertRows(q, 'ticks', [tick('t1', { idle_sec: 999 }), tick('t1', { idle_sec: 7 })])
    const got = await q(`SELECT idle_sec FROM ticks WHERE id = 't1'`)
    expect(got).toEqual([{ idle_sec: 4 }])
    expect(await q('SELECT count(*)::int AS n FROM ticks')).toEqual([{ n: 2 }])
  })

  it('stores captures with jsonb promises and arrays', async () => {
    const cap = capture('f1')
    await upsertRows(q, 'captures', [cap, cap])
    await upsertRows(q, 'captures', [cap])
    const got = await q('SELECT * FROM captures')
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({
      frame_id: 'f1',
      promises: cap.promises,
      urls: cap.urls,
      keywords: cap.keywords,
      confidence: 0.8,
      capture_quality: 'good',
    })
    const hit = await q(
      `SELECT frame_id FROM captures WHERE tsv @@ plainto_tsquery('english', 'coding')`,
    )
    expect(hit).toEqual([{ frame_id: 'f1' }])
  })

  it('updates batch status, attempts and error only', async () => {
    const batch: Batch = {
      id: 'b1',
      from_ts: '2026-12-16T08:00:00Z',
      to_ts: '2026-12-16T08:15:00Z',
      frame_ids: ['f1'],
      status: 'pending',
      attempts: 0,
      error: null,
      prompt_version: 'p1',
      model: 'm1',
    }
    await upsertRows(q, 'batches', [batch])
    await upsertRows(q, 'batches', [
      { ...batch, status: 'failed', attempts: 2, error: 'rate limit', model: 'other' },
    ])
    expect(await q('SELECT status, attempts, error, model FROM batches')).toEqual([
      { status: 'failed', attempts: 2, error: 'rate limit', model: 'm1' },
    ])
  })

  it('extends coverage to_ts', async () => {
    const cov: Coverage = {
      id: 'c1',
      from_ts: '2026-12-16T08:00:00Z',
      to_ts: null,
      kind: 'agent_up',
    }
    await upsertRows(q, 'coverage', [cov])
    await upsertRows(q, 'coverage', [{ ...cov, to_ts: '2026-12-16T09:00:00Z', kind: 'paused' }])
    const got = await q('SELECT to_ts, kind FROM coverage')
    expect(got).toHaveLength(1)
    expect(got[0]?.kind).toBe('agent_up')
    expect(new Date(String(got[0]?.to_ts)).toISOString()).toBe('2026-12-16T09:00:00.000Z')
  })

  it('rewrites cards on conflict and dedupes ids inside one call', async () => {
    const card: Card = {
      id: 'k1',
      batch_id: 'b1',
      start_ts: '2026-12-16T08:00:00Z',
      end_ts: '2026-12-16T08:30:00Z',
      category: 'work',
      title: 'Parser work',
      summary: 's',
      detail: 'd',
      apps: ['Code'],
      project_guess: null,
      frame_ids: ['f1'],
      prompt_version: 'p1',
      model: 'm1',
      built_at: '2026-12-16T09:00:00Z',
    }
    await upsertRows(q, 'cards', [card, { ...card, title: 'Lexer work' }])
    await upsertRows(q, 'cards', [{ ...card, summary: 'new summary' }])
    expect(await q('SELECT title, summary FROM cards')).toEqual([
      { title: 'Parser work', summary: 'new summary' },
    ])
    const hit = await q(`SELECT id FROM cards WHERE tsv @@ plainto_tsquery('english', 'parser')`)
    expect(hit).toEqual([{ id: 'k1' }])
  })

  it('writes jsonb objects for days and the ledger', async () => {
    const day: Day = {
      id: '2026-12-16',
      metrics: { focus_min: 120 },
      digest: null,
      open_loops: ['reply to Asha'],
      source_ids: ['e1'],
      prompt_version: 'p1',
      model: 'm1',
      built_at: '2026-12-17T00:00:00Z',
    }
    await upsertRows(q, 'days', [day])
    const led: CallLedger = {
      id: 'l1',
      ts: '2026-12-16T08:00:00Z',
      purpose: 'batch',
      ref_id: null,
      model: 'm1',
      ok: true,
      input_tokens: 10,
      output_tokens: 5,
      duration_ms: 1200,
      error: null,
    }
    await upsertRows(q, 'call_ledger', [led, led])
    expect(await q('SELECT metrics, open_loops FROM days')).toEqual([
      { metrics: { focus_min: 120 }, open_loops: ['reply to Asha'] },
    ])
    expect(await q('SELECT ref_id, duration_ms FROM call_ledger')).toEqual([
      { ref_id: null, duration_ms: 1200 },
    ])
  })

  it('splits large inputs into several statements', async () => {
    const rows = Array.from({ length: 6000 }, (_, i) => tick(`bulk${i}`))
    expect(await upsertRows(q, 'ticks', rows)).toBe(6000)
    expect(await q(`SELECT count(*)::int AS n FROM ticks WHERE id LIKE 'bulk%'`)).toEqual([
      { n: 6000 },
    ])
  })

  it('does nothing for no rows and rejects unknown tables', async () => {
    expect(await upsertRows(q, 'ticks', [])).toBe(0)
    await expect(upsertRows(q, 'setup_codes' as TableName, [{ hash: 'x' }])).rejects.toThrow(
      /not allowed/,
    )
    await expect(
      upsertRows(q, 'ticks; DROP TABLE ticks' as TableName, [tick('x')]),
    ).rejects.toThrow(/not allowed/)
  })
})

describe('eval tables', () => {
  const question: EvalQuestion = {
    id: 'q1',
    text: 'When did I last use Figma?',
    type: 'last_time',
    asked_at: '2026-12-18T00:30:00.000Z',
    source: 'sql',
    status: 'accepted',
    created_at: '2026-12-18T01:00:00.000Z',
    gold_kind: 'date',
    gold: { day: '2026-12-15' },
  }
  const run: EvalRun = {
    id: 'r1',
    started_at: '2026-12-18T01:00:00.000Z',
    variants: ['b0', 'full'],
    summary: null,
  }
  const result: EvalResult = {
    id: 'x1',
    run_id: 'r1',
    variant: 'full',
    question_id: 'q1',
    answer_text: 'On 2026-12-15.',
    cited_ids: ['e1', 'f,1'],
    dropped: 0,
    input_tokens: 900,
    output_tokens: 40,
    turns: 3,
    latency_ms: 1500,
    score: null,
    correct: null,
    grader: 'none',
    created_at: '2026-12-18T01:01:00.000Z',
  }

  it('stores questions once, keeping the owner decision on a rerun', async () => {
    await upsertRows(q, 'eval_questions', [question])
    await q(`UPDATE eval_questions SET status = 'rejected' WHERE id = 'q1'`)
    await upsertRows(q, 'eval_questions', [question])
    expect(await q('SELECT status, gold FROM eval_questions')).toEqual([
      { status: 'rejected', gold: { day: '2026-12-15' } },
    ])
  })

  it('keeps a missing summary as SQL null and updates it later', async () => {
    await upsertRows(q, 'eval_runs', [run])
    expect(await q('SELECT summary IS NULL AS missing FROM eval_runs')).toEqual([{ missing: true }])
    await upsertRows(q, 'eval_runs', [{ ...run, summary: { win: { pass: true } } }])
    expect(await q('SELECT summary FROM eval_runs')).toEqual([{ summary: { win: { pass: true } } }])
  })

  it('stores a result and lets the owner grade it afterwards', async () => {
    await upsertRows(q, 'eval_results', [result])
    await upsertRows(q, 'eval_results', [{ ...result, score: 1, correct: true, grader: 'owner' }])
    expect(await q('SELECT cited_ids, score, correct, grader FROM eval_results')).toEqual([
      { cited_ids: ['e1', 'f,1'], score: 1, correct: true, grader: 'owner' },
    ])
  })
})
