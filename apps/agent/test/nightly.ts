import { PGlite } from '@electric-sql/pglite'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { dayBounds, migrate, type Query, upsertRows } from '@smt/db'
import type { ClaudeCall, ClaudeResult } from '../src/claude.ts'
import type { NightlyDeps } from '../src/nightly/ask.ts'

export const NOW = new Date('2026-12-19T10:00:00Z')
export const DAY = '2026-12-18'
const BUILT = '2026-12-19T09:00:00Z'

export async function nightlyDb(): Promise<{ q: Query; close: () => Promise<void> }> {
  const db = await PGlite.create({ extensions: { pg_trgm } })
  const q: Query = async (text, params) => {
    if (params === undefined)
      return ((await db.exec(text)).at(-1)?.rows ?? []) as Record<string, unknown>[]
    return (await db.query(text, params)).rows as Record<string, unknown>[]
  }
  await migrate(q)
  return { q, close: () => db.close() }
}

export async function wipe(q: Query): Promise<void> {
  await q(
    `TRUNCATE episodes, captures, cards, days, weeks, projects, project_proposals, commitments,
     commitment_events, facts, call_ledger`,
  )
}

const at = (day: string, minutes: number) =>
  new Date(Date.parse(dayBounds(day, 330).from) + minutes * 60_000).toISOString()

export function shot(frame_id: string, ts: string, over: Record<string, unknown> = {}) {
  return {
    frame_id,
    batch_id: 'b1',
    ts,
    activity: 'Editing code',
    apps: ['Code'],
    documents: [],
    urls: [],
    people: [],
    queries: [],
    action_items: [],
    promises: [],
    visible_text: '',
    retrieval_text: '',
    keywords: [],
    capture_quality: 'good',
    confidence: 0.9,
    source_ids: [],
    prompt_version: 'memory-v1',
    model: 'code',
    built_at: BUILT,
    ...over,
  }
}

export type Seed = { episodes?: number; metrics?: Record<string, unknown>; text?: string }

// One day with `episodes` code-made episodes, each with a card and a good capture.
export async function seedDay(q: Query, day: string, seed: Seed = {}): Promise<string[]> {
  const count = seed.episodes ?? 2
  const prov = { source_ids: [], prompt_version: 'memory-v1', model: 'code', built_at: BUILT }
  await upsertRows(q, 'days', [
    {
      id: day,
      metrics: seed.metrics ?? { active_min: 120, focus_min: 90, meeting_min: 30, episodes: count },
      digest: null,
      open_loops: [],
      ...prov,
    },
  ])
  const ids: string[] = []
  const episodes = []
  const captures = []
  const cards = []
  for (let i = 0; i < count; i++) {
    const id = `ep-${day}-${i}`
    const frame = `f-${day}-${i}`
    ids.push(id)
    episodes.push({
      id,
      start_ts: at(day, 60 + i * 40),
      end_ts: at(day, 85 + i * 40),
      active_min: 25,
      wall_min: 25,
      key: id,
      kind: 'focus',
      capture_ids: [frame],
      interruptions: 0,
      project_id: null,
      title: `Code window ${i}`,
      summary: '',
      retrieval_text: 'code',
      ...prov,
    })
    captures.push(
      shot(frame, at(day, 65 + i * 40), {
        visible_text: seed.text ?? `webhook retry handler ${i}`,
        retrieval_text: `Editing the webhook retry handler, part ${i}`,
      }),
    )
    cards.push({
      id: `c-${day}-${i}`,
      batch_id: 'b1',
      start_ts: at(day, 60 + i * 40),
      end_ts: at(day, 85 + i * 40),
      category: 'Coding',
      title: 'Webhook work',
      summary: 'Retry handling.',
      detail: '',
      apps: [],
      project_guess: null,
      frame_ids: [],
      ...prov,
    })
  }
  await upsertRows(q, 'episodes', episodes)
  await upsertRows(q, 'captures', captures)
  await upsertRows(q, 'cards', cards)
  return ids
}

export async function seedPromise(
  q: Query,
  id: string,
  over: Record<string, unknown> = {},
): Promise<void> {
  await upsertRows(q, 'commitments', [
    {
      id,
      text: 'Send the invoice to Priya',
      direction: 'i_owe',
      counterparty: 'Priya',
      due_text: null,
      due_ts: null,
      quote: 'I will send the invoice',
      capture_id: 'f-origin',
      status: 'open',
      created_ts: at(DAY, 120),
      source_ids: [],
      prompt_version: 'memory-v1',
      model: 'code',
      built_at: BUILT,
      ...over,
    },
  ])
}

export type Fake = { claude: ClaudeCall; prompts: string[]; schemas: object[] }

export function ok(output: unknown): ClaudeResult {
  return { ok: true, output, usage: { input_tokens: 1000, output_tokens: 100 }, duration_ms: 50 }
}

// A claude stand-in: `answer` sees each prompt and returns the result for it.
export function fake(answer: (prompt: string, schema: object, n: number) => ClaudeResult): Fake {
  const prompts: string[] = []
  const schemas: object[] = []
  const claude: ClaudeCall = async ({ schema, content }) => {
    const text = content.map((b) => (b.type === 'text' ? b.text : '')).join('')
    prompts.push(text)
    schemas.push(schema)
    return answer(text, schema, prompts.length)
  }
  return { claude, prompts, schemas }
}

export function deps(q: Query, claude: ClaudeCall, over: Partial<NightlyDeps> = {}): NightlyDeps {
  let n = 0
  return {
    q,
    claude,
    newId: () => `id-${++n}-${Math.random().toString(36).slice(2, 8)}`,
    dailyCap: 8,
    ...over,
  }
}

export const idsIn = (prompt: string, prefix: string): string[] => [
  ...new Set(
    [...prompt.matchAll(new RegExp(`"id":"(${prefix}[^"]+)"`, 'g'))].map((m) => m[1] ?? ''),
  ),
]

export const lines = (n: number, cite: string, text = 'Worked on the webhook retry handler') =>
  Array.from({ length: n }, () => ({ text, cites: [cite] }))
