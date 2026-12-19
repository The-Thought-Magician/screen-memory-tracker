import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Batch, CallLedger, Capture, Card, Coverage, Frame } from '@smt/db'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { type AnalyseDeps, analyseBatch, capFromEnv, QUOTA_KEY } from './analyse.ts'
import { batchKey, windowAt } from './batch.ts'
import type { ClaudeCall, ClaudeResult } from './claude.ts'
import { openStore, type Store } from './store.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
const window = windowAt(Date.parse('2026-12-19T06:15:00Z'))
const usage = { input_tokens: 100, output_tokens: 20 }
let dir = ''
let store: Store
let clock = Date.parse('2026-12-19T06:40:00Z')
let results: ClaudeResult[] = []
let requests: Parameters<ClaudeCall>[0][] = []
let n = 0

const claude: ClaudeCall = async (req) => {
  requests.push(req)
  const next = results.shift()
  if (!next) throw new Error('no fake result left')
  return next
}

const deps = (over: Partial<AnalyseDeps> = {}): AnalyseDeps => ({
  store,
  dataDir: dir,
  claude,
  now: () => new Date(clock),
  newId: () => `id-${++n}`,
  dailyCap: 120,
  ...over,
})

const entry = (label: string) => ({
  frame: label,
  activity: 'Editing',
  apps: ['Code'],
  documents: [],
  urls: [],
  people: [],
  queries: [],
  action_items: [],
  promises: [],
  visible_text: 'text',
  retrieval_text: 'Saturday 19 December 2026, 11:46 IST: editing.',
  keywords: ['code'],
  capture_quality: 'good',
  confidence: 0.8,
})

const answer = (cards: object[] = [{ start_min: 0, end_min: 15 }]) => ({
  cards: cards.map((c) => ({
    category: 'Coding',
    title: 'Fixing the parser',
    summary: 's',
    detail: 'd',
    apps: ['Code'],
    project_guess: null,
    ...c,
  })),
  frames: [entry('f1'), entry('f2')],
})

const ok = (output: unknown): ClaudeResult => ({ ok: true, output, usage, duration_ms: 900 })
const fail = (
  kind: 'rate_limit' | 'schema' | 'timeout' | 'other',
  message: string = kind,
): ClaudeResult => ({
  ok: false,
  kind,
  message,
  usage,
  duration_ms: 50,
})

const prompt = (i: number): string => {
  const block = requests[i]?.content[0]
  return block?.type === 'text' ? block.text : ''
}

const sent = (table: string) =>
  store
    .takeUnsent(1000)
    .filter((r) => r.table_name === table)
    .map((r) => JSON.parse(r.row_json))

async function addFrame(id: string, minute: number, monitor = 1): Promise<void> {
  const path = `shots/${id}.webp`
  await mkdir(join(dir, 'shots'), { recursive: true })
  await sharp({ create: { width: 1800, height: 1000, channels: 3, background: '#224' } })
    .webp()
    .toFile(join(dir, path))
  const f: Frame = {
    id,
    tick_id: `t-${id}`,
    ts: new Date(Date.parse(window.from_ts) + minute * 60_000).toISOString(),
    monitor,
    focused: monitor === 1,
    width: 1800,
    height: 1000,
    path,
    sha1: 'x',
  }
  store.addFrame(f)
}

beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'analyse-'))
  store = openStore(join(dir, 'agent.db'))
  clock = Date.parse('2026-12-19T06:40:00Z')
  results = []
  requests = []
  n = 0
  await addFrame('u1', 1)
  await addFrame('u2', 9, 2)
  store.enqueue('ticks', {
    id: 't1',
    ts: '2026-12-19T06:16:00.000Z',
    state: 'active',
    tz_offset_min: 330,
    fg_monitor: 1,
    fg_app: 'Code.exe',
    fg_title: 'main.ts',
  })
})
afterEach(async () => {
  store.close()
  await rm(dir, { recursive: true, force: true })
})

describe('analyseBatch success', () => {
  it('writes pending first, then cards, captures, a ledger row and the done batch', async () => {
    results = [ok(answer())]
    expect(await analyseBatch(deps(), window)).toEqual({ status: 'done' })

    const rows = store.takeUnsent(1000).map((r) => r.table_name)
    expect(rows.indexOf('batches')).toBeLessThan(rows.indexOf('cards'))
    const batches = sent('batches') as Batch[]
    expect(batches.map((b) => b.status)).toEqual(['pending', 'done'])
    expect(batches[1]).toMatchObject({
      id: 'b-2026-12-19T06:15Z',
      attempts: 1,
      frame_ids: ['u1', 'u2'],
      prompt_version: 'card-v1',
    })
    expect((sent('cards') as Card[]).map((c) => c.id)).toEqual(['b-2026-12-19T06:15Z-c1'])
    expect((sent('captures') as Capture[]).map((c) => c.frame_id)).toEqual(['u1', 'u2'])
    expect(sent('call_ledger')[0]).toMatchObject({
      purpose: 'batch',
      ref_id: window.id,
      ok: true,
      input_tokens: 100,
      output_tokens: 20,
      duration_ms: 900,
      error: null,
    })
  })

  it('sends one text prompt, then a label and an image for each frame', async () => {
    results = [ok(answer())]
    await analyseBatch(deps(), window)
    const [req] = requests
    const types = req?.content.map((b) => b.type)
    expect(types).toEqual(['text', 'text', 'image', 'text', 'image'])
    const texts = req?.content
      .filter((b) => b.type === 'text')
      .map((b) => (b as { text: string }).text)
    expect(texts?.[1]).toBe('Frame f1 · 11:46 IST · monitor 1 (focused)')
    expect(texts?.[2]).toBe('Frame f2 · 11:54 IST · monitor 2 (not focused)')
    expect(texts?.[0]).toContain('exactly ONE card')
    expect(texts?.[0]).toContain('main.ts')
  })

  it('does nothing for a window that is already done, so a re-run is idempotent', async () => {
    results = [ok(answer())]
    await analyseBatch(deps(), window)
    expect(await analyseBatch(deps(), window)).toEqual({ status: 'skipped' })
    expect(requests).toHaveLength(1)
  })

  it('uses continuing mode and shows the previous card when one ended within 5 minutes', async () => {
    store.enqueue('cards', {
      id: 'old',
      end_ts: '2026-12-19T06:15:00.000Z',
      category: 'Writing',
      title: 'Drafting the memo',
      summary: 's',
    })
    results = [
      ok(
        answer([
          { start_min: 0, end_min: 7 },
          { start_min: 7, end_min: 15 },
        ]),
      ),
    ]
    expect(await analyseBatch(deps(), window)).toEqual({ status: 'done' })
    const text = prompt(0)
    expect(text).toContain('Drafting the memo')
    expect(text).toContain('1 to 3 cards')
    expect(sent('cards').map((c) => c.id)).toContain('old')
    expect(sent('cards').filter((c) => c.batch_id === window.id)).toHaveLength(2)
  })

  it('skips a window whose screenshots are gone', async () => {
    await rm(join(dir, 'shots'), { recursive: true })
    expect(await analyseBatch(deps(), window)).toEqual({ status: 'skipped' })
    expect(requests).toHaveLength(0)
  })
})

describe('retries and failure', () => {
  it('retries once with the problems appended and succeeds', async () => {
    results = [ok({ cards: [], frames: [] }), ok(answer())]
    expect(await analyseBatch(deps(), window)).toEqual({ status: 'done' })
    expect(requests).toHaveLength(2)
    expect(prompt(1)).toContain('no valid card is left')
    expect(prompt(0)).not.toContain('<problems>')
    expect((sent('batches') as Batch[]).at(-1)).toMatchObject({ status: 'done', attempts: 2 })
    expect((sent('call_ledger') as CallLedger[]).map((r) => r.ok)).toEqual([false, true])
  })

  it('retries a schema error once, then stores exactly one failed row and no card', async () => {
    results = [fail('schema', 'no structured_output (error_max_turns)'), fail('schema')]
    expect(await analyseBatch(deps(), window)).toEqual({ status: 'failed' })
    expect(requests).toHaveLength(2)
    expect(sent('cards')).toEqual([])
    expect(sent('captures')).toEqual([])
    const failed = (sent('batches') as Batch[]).filter((b) => b.status === 'failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatchObject({ attempts: 2, error: 'schema: schema' })
    expect(sent('call_ledger')).toHaveLength(2)
  })

  it('fails after validation errors on both calls', async () => {
    results = [ok({ cards: [], frames: [] }), ok({ cards: [], frames: [] })]
    expect(await analyseBatch(deps(), window)).toEqual({ status: 'failed' })
    const failed = (sent('batches') as Batch[]).filter((b) => b.status === 'failed')
    expect(failed).toHaveLength(1)
    expect(failed[0]?.error).toContain('validation: ')
    expect(sent('cards')).toEqual([])
  })

  it('does not retry a timeout in the same run, and a later run uses the 2 attempts left', async () => {
    results = [fail('timeout', 'claude did not finish in time')]
    expect(await analyseBatch(deps(), window)).toEqual({ status: 'failed' })
    expect(requests).toHaveLength(1)
    expect(JSON.parse(store.get(batchKey(window.id)) ?? '{}')).toMatchObject({
      status: 'failed',
      attempts: 1,
    })

    results = [fail('schema'), fail('schema')]
    await analyseBatch(deps(), window)
    expect(requests).toHaveLength(3)
    expect(JSON.parse(store.get(batchKey(window.id)) ?? '{}')).toMatchObject({ attempts: 3 })
  })

  it('stops after 3 attempts in total and never calls again', async () => {
    store.set(batchKey(window.id), JSON.stringify({ status: 'failed', attempts: 2, error: 'x' }))
    results = [fail('other', 'boom'), fail('other')]
    await analyseBatch(deps(), window)
    expect(requests).toHaveLength(1)
    expect(await analyseBatch(deps(), window)).toEqual({ status: 'skipped' })
    expect(requests).toHaveLength(1)
  })
})

describe('rate limit', () => {
  it('pauses all analysis for 30 minutes, records coverage and keeps the batch pending', async () => {
    results = [fail('rate_limit', 'Claude usage limit reached')]
    const out = await analyseBatch(deps(), window)
    expect(out).toEqual({ status: 'paused', resume_at: '2026-12-19T07:10:00.000Z' })
    expect(store.get(QUOTA_KEY)).toBe('2026-12-19T07:10:00.000Z')
    const [row] = sent('coverage') as Coverage[]
    expect(row).toMatchObject({
      kind: 'quota_paused',
      from_ts: '2026-12-19T06:40:00.000Z',
      to_ts: '2026-12-19T07:10:00.000Z',
    })
    expect((sent('batches') as Batch[]).map((b) => b.status)).toEqual(['pending'])
    expect(JSON.parse(store.get(batchKey(window.id)) ?? '{}')).toMatchObject({
      status: 'pending',
      attempts: 0,
    })
    expect(sent('call_ledger')[0]).toMatchObject({
      ok: false,
      error: 'rate_limit: Claude usage limit reached',
    })

    expect(await analyseBatch(deps(), window)).toEqual({
      status: 'paused',
      resume_at: '2026-12-19T07:10:00.000Z',
    })
    expect(requests).toHaveLength(1)
  })

  it('resumes after the pause time', async () => {
    store.set(QUOTA_KEY, '2026-12-19T06:30:00.000Z')
    results = [ok(answer())]
    expect(await analyseBatch(deps(), window)).toEqual({ status: 'done' })
  })
})

describe('daily cap', () => {
  it('counts batch calls from the local ledger in the last 24 hours', async () => {
    const row = (id: string, ts: string, purpose: string) =>
      store.enqueue('call_ledger', { id, ts, purpose })
    row('a', '2026-12-19T05:00:00.000Z', 'batch')
    row('b', '2026-12-19T05:30:00.000Z', 'batch')
    row('c', '2026-12-19T05:45:00.000Z', 'question')
    row('d', '2026-12-17T05:00:00.000Z', 'batch')
    results = [ok(answer())]
    expect(await analyseBatch(deps({ dailyCap: 2 }), window)).toEqual({ status: 'capped' })
    expect(requests).toHaveLength(0)
    expect((sent('batches') as Batch[]).map((b) => b.status)).toEqual(['pending'])

    expect(await analyseBatch(deps({ dailyCap: 3 }), window)).toEqual({ status: 'done' })
  })

  it('reads the cap from SMT_BATCH_CAP and falls back to 120', () => {
    expect(capFromEnv({ SMT_BATCH_CAP: '50' })).toBe(50)
    expect(capFromEnv({ SMT_BATCH_CAP: 'x' })).toBe(120)
    expect(capFromEnv({ SMT_BATCH_CAP: '0' })).toBe(120)
    expect(capFromEnv({})).toBe(120)
  })
})
