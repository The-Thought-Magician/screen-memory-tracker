import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { type CallLedger, upsertRows } from '@smt/db'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { memoryDb, NOW, type Seeded } from '../test/pg.ts'
import { askBaseline, BASELINE_ROWS, baselinePrompt, selectRows } from './baseline.ts'
import type { ClaudeCall, ClaudeResult } from './claude.ts'
import { anyWord } from './mcp/search.ts'
import { openStore, type Store } from './store.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
const DAY = { from: '2026-12-16T22:30:00.000Z', to: '2026-12-17T22:30:00.000Z' }
const Q = {
  id: 'q1',
  text: 'What stripe webhook error did I see last Thursday?',
  asked_at: NOW.toISOString(),
}

let db: Seeded
let dir = ''
let store: Store
let prompts: string[]
let result: ClaudeResult
let ids = 0

beforeAll(async () => {
  db = await memoryDb()
  const rows = Array.from({ length: 30 }, (_, i) => ({
    frame_id: `z${i}`,
    batch_id: 'b1',
    ts: new Date(Date.UTC(2026, 11, 17, 7, i)).toISOString(),
    activity: 'zebra',
    apps: [],
    documents: [],
    urls: [],
    people: [],
    queries: [],
    action_items: [],
    promises: [],
    visible_text: `zebra ${'filler '.repeat(i)}`,
    retrieval_text: `zebra ${i}`,
    keywords: [],
    capture_quality: 'good',
    confidence: 0.5,
    source_ids: [],
    prompt_version: 'v1',
    model: 'm',
  }))
  await upsertRows(db.q, 'captures', rows)
})
afterAll(() => db.close())
beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'baseline-'))
  store = openStore(join(dir, 'agent.db'))
  prompts = []
  ids = 0
  result = {
    ok: true,
    output: { text: 'ERR_CONNECTION_RESET at 10:35 IST.', cited: [{ id: 'f1', kind: 'capture' }] },
    usage: { input_tokens: 900, output_tokens: 40 },
    duration_ms: 1500,
  }
})
afterEach(async () => {
  store.close()
  await rm(dir, { recursive: true, force: true })
})

const claude: ClaudeCall = async ({ content }) => {
  for (const block of content) if (block.type === 'text') prompts.push(block.text)
  return result
}

const deps = () => ({ claude, reader: db.q, store, now: () => NOW, newId: () => `b${++ids}` })

describe('anyWord', () => {
  it('keeps distinct words of three letters or more, joined by or', () => {
    expect(anyWord('What is the Stripe error? stripe, ERR_CONNECTION')).toBe(
      'what or the or stripe or error or err_connection',
    )
    expect(anyWord('a b')).toBe('')
  })
})

describe('selectRows', () => {
  it('returns matching captures and cards in the range by rank', async () => {
    const rows = await selectRows(db.q, 'stripe webhook error', DAY)
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining(['f1', 'c1']))
    expect(rows.every((r) => r.kind === 'capture' || r.kind === 'card')).toBe(true)
    const ranks = rows.map((r) => Number(r.rank))
    expect(ranks).toEqual([...ranks].sort((a, b) => b - a))
  })

  it('caps the list at 20 rows', async () => {
    const rows = await selectRows(db.q, 'zebra', DAY)
    expect(rows).toHaveLength(BASELINE_ROWS)
    expect(BASELINE_ROWS).toBe(20)
  })

  it('leaves out rows outside the range and junk captures', async () => {
    const rows = await selectRows(db.q, 'webhook connection', DAY)
    expect(rows.map((r) => r.id)).not.toContain('f3')
    const off = await selectRows(db.q, 'webhook', {
      from: '2026-12-01T00:00:00Z',
      to: '2026-12-02T00:00:00Z',
    })
    expect(off).toEqual([])
  })

  it('returns nothing for a question with no usable words', async () => {
    expect(await selectRows(db.q, 'a b', DAY)).toEqual([])
  })
})

describe('baselinePrompt', () => {
  it('lists each row with its id, kind and IST time', () => {
    const prompt = baselinePrompt('why?', 'Sat 2026-12-19 15:30 IST', [
      { id: 'f1', kind: 'capture', ts: new Date('2026-12-17T05:05:00Z'), text: 'hello' },
    ])
    expect(prompt).toContain('Rows (1):')
    expect(prompt).toContain(
      '{"id":"f1","kind":"capture","time":"Thu 2026-12-17 10:35 IST","text":"hello"}',
    )
    expect(prompt).toContain('Question asked at Sat 2026-12-19 15:30 IST: why?')
  })
})

describe('askBaseline', () => {
  it('makes one call over the rows found in the time range from the question', async () => {
    const out = await askBaseline(deps(), Q)
    if (!out.ok) throw new Error(out.message)
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('"id":"f1"')
    expect(out.cited).toEqual([{ id: 'f1', kind: 'capture', ts: '2026-12-17T05:05:00.000Z' }])
    expect(out.row).toMatchObject({
      prompt_version: 'baseline-v1',
      tool_calls: [],
      input_tokens: 900,
      latency_ms: 1500,
      cited_ids: ['f1'],
    })
    expect(out.row.plan).toMatchObject({ type: 'baseline', dropped: [] })
    expect(out.row.plan.rows).toEqual(expect.arrayContaining(['f1']))
  })

  it('falls back to the past 30 days and drops citations outside the range', async () => {
    result = {
      ok: true,
      output: {
        text: 'x',
        cited: [
          { id: 'f1', kind: 'capture' },
          { id: 'e0', kind: 'episode' },
        ],
      },
      usage: { input_tokens: 1, output_tokens: 1 },
      duration_ms: 1,
    }
    const out = await askBaseline(deps(), { ...Q, text: 'what stripe webhook error was there' })
    if (!out.ok) throw new Error(out.message)
    expect(out.cited.map((c) => c.id)).toEqual(['f1', 'e0'])
    const old = await askBaseline(deps(), { ...Q, text: 'webhook on 2026-12-16' })
    if (!old.ok) throw new Error(old.message)
    expect(old.cited.map((c) => c.id)).toEqual(['e0'])
    expect(old.text).toContain('Removed 1 citation(s)')
  })

  it('never reads rows after the asked time, even when the question names a later range', async () => {
    const asked = {
      ...Q,
      text: 'What was the zebra work this week?',
      asked_at: '2026-12-17T07:10:00.000Z',
    }
    await askBaseline(deps(), asked)
    const listed = [...(prompts[0]?.matchAll(/"id":"(z\d+)"/g) ?? [])].map((m) => m[1])
    expect(listed.length).toBeGreaterThan(0)
    expect(listed.every((id) => Number(id?.slice(1)) < 10)).toBe(true)
  })

  it('logs an eval ledger row, and the error when the call fails', async () => {
    await askBaseline(deps(), Q)
    result = {
      ok: false,
      kind: 'other',
      message: 'boom',
      usage: { input_tokens: 1, output_tokens: 0 },
      duration_ms: 5,
    }
    const out = await askBaseline(deps(), Q)
    expect(out).toEqual({ ok: false, message: 'The baseline failed: boom' })
    const ledger = store.logged<CallLedger>(
      'call_ledger',
      'ts',
      '2026-12-01T00:00:00Z',
      '2027-01-01T00:00:00Z',
    )
    expect(ledger.map((r) => [r.purpose, r.ok])).toEqual([
      ['eval', true],
      ['eval', false],
    ])
  })
})
