import { PGlite } from '@electric-sql/pglite'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { migrate, type Query, upsertRows } from '@smt/db'

export const NOW = new Date('2026-12-19T10:00:00Z')

const built = { source_ids: [], prompt_version: 'v1', model: 'm', built_at: '2026-12-17T12:00:00Z' }

const tick = (n: number, ts: string, state: string, app: string | null) => ({
  id: `t${n}`,
  ts,
  tz_offset_min: 330,
  state,
  idle_sec: state === 'idle' ? 400 : 0,
  fg_monitor: app ? 1 : null,
  fg_app: app,
  fg_title: app,
  fg_url: null,
  changed: true,
  frame_ids: [],
})

function ticks() {
  const rows = []
  const at = (hour: number, minute: number) =>
    new Date(Date.UTC(2026, 11, 17, hour, minute)).toISOString()
  for (let i = 0; i < 11; i++) rows.push(tick(i, at(5, 2 * i), 'active', 'Code'))
  for (let i = 0; i < 3; i++) rows.push(tick(20 + i, at(5, 22 + 2 * i), 'idle', null))
  for (let i = 0; i < 6; i++) rows.push(tick(30 + i, at(6, 2 * i), 'active', 'Chrome'))
  return rows
}

const capture = (frame_id: string, ts: string, fields: Record<string, unknown>) => ({
  frame_id,
  batch_id: 'b1',
  ts,
  activity: '',
  apps: [],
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
  prompt_version: 'v1',
  model: 'm',
  ...fields,
})

const card = (id: string, start_ts: string, end_ts: string, fields: Record<string, unknown>) => ({
  id,
  batch_id: 'b1',
  start_ts,
  end_ts,
  detail: '',
  apps: [],
  project_guess: null,
  frame_ids: [],
  source_ids: [],
  prompt_version: 'v1',
  model: 'm',
  built_at: built.built_at,
  ...fields,
})

const episode = (
  id: string,
  start_ts: string,
  end_ts: string,
  fields: Record<string, unknown>,
) => ({
  id,
  start_ts,
  end_ts,
  active_min: 20,
  wall_min: 20,
  key: id,
  kind: 'work',
  capture_ids: [],
  interruptions: 0,
  project_id: null,
  ...built,
  ...fields,
})

export const SEED = {
  ticks: ticks(),
  coverage: [
    { id: 'cv1', from_ts: '2026-12-17T05:26:00Z', to_ts: '2026-12-17T05:58:00Z', kind: 'asleep' },
  ],
  cards: [
    card('c1', '2026-12-17T05:00:00Z', '2026-12-17T05:20:00Z', {
      category: 'coding',
      title: 'Payments service refactor',
      summary: 'Refactored the payments webhook handler and fixed a connection reset.',
      project_guess: 'payments',
    }),
    card('c2', '2026-12-17T06:00:00Z', '2026-12-17T06:12:00Z', {
      category: 'research',
      title: 'Reading Postgres docs on trigram indexes',
      summary: 'Read the pg_trgm documentation about similarity thresholds.',
    }),
  ],
  captures: [
    capture('f1', '2026-12-17T05:05:00Z', {
      activity: 'Editing webhook.ts in VS Code',
      apps: ['Code'],
      documents: ['webhook.ts'],
      urls: ['https://github.com/acme/payments-service'],
      people: ['Priya Sharma'],
      action_items: ['Send the invoice to Priya'],
      visible_text: 'Error ERR_CONNECTION_RESET in the stripe webhook handler at line 88',
      retrieval_text:
        'Thu 2026-12-17, 10:35 IST, VS Code on payments-service, fixing the webhook connection reset.',
      keywords: ['stripe', 'webhook', 'refactor'],
    }),
    capture('f2', '2026-12-17T06:03:00Z', {
      activity: 'Reading Postgres documentation',
      apps: ['Chrome'],
      urls: ['https://www.postgresql.org/docs/current/pgtrgm.html'],
      visible_text: 'pg_trgm similarity threshold default 0.3',
      retrieval_text: 'Thu 2026-12-17, 11:33 IST, Chrome on the pg_trgm docs page.',
      keywords: ['trigram', 'similarity'],
    }),
    capture('f3', '2026-12-17T05:40:00Z', {
      activity: 'Lock screen',
      visible_text: 'webhook connection',
      retrieval_text: 'lock screen',
      capture_quality: 'junk',
    }),
  ],
  episodes: [
    episode('e0', '2026-12-16T05:00:00Z', '2026-12-16T05:30:00Z', {
      title: 'Standup call',
      summary: 'Daily standup with the payments team.',
      retrieval_text: 'Wed 2026-12-16, 10:30 IST, standup call on Meet.',
    }),
    episode('e1', '2026-12-17T05:00:00Z', '2026-12-17T05:20:00Z', {
      title: 'Payments webhook refactor',
      summary: 'Refactored the stripe webhook handler in payments-service.',
      retrieval_text: 'Thu 2026-12-17, 10:30 IST, VS Code, stripe webhook refactor.',
      capture_ids: ['f1'],
    }),
    episode('e2', '2026-12-17T06:00:00Z', '2026-12-17T06:12:00Z', {
      title: 'Postgres trigram research',
      summary: 'Read about pg_trgm similarity.',
      retrieval_text: 'Thu 2026-12-17, 11:30 IST, Chrome, pg_trgm documentation.',
      capture_ids: ['f2'],
    }),
  ],
  days: [
    {
      id: '2026-12-17',
      metrics: { active_min: 34 },
      digest: 'Refactored webhooks, then read about trigrams.',
      open_loops: ['invoice for Priya'],
      ...built,
    },
  ],
  weeks: [
    { id: '2026-W51', start_day: '2026-12-14', metrics: {}, deltas: {}, digest: null, ...built },
  ],
  entities: [
    {
      id: 'n1',
      type: 'person',
      name: 'Priya Sharma',
      first_seen: '2026-12-10T05:00:00Z',
      last_seen: '2026-12-17T05:05:00Z',
      ...built,
    },
    {
      id: 'n2',
      type: 'repo',
      name: 'payments-service',
      first_seen: '2026-12-01T05:00:00Z',
      last_seen: '2026-12-17T05:05:00Z',
      ...built,
    },
  ],
  entity_aliases: [
    {
      id: 'a1',
      entity_id: 'n1',
      alias: 'Priya',
      source: 'code',
      valid_from: '2026-12-10T05:00:00Z',
    },
    { id: 'a2', entity_id: 'n1', alias: 'PS', source: 'owner', valid_from: '2026-12-10T05:00:00Z' },
  ],
  mentions: [
    {
      id: 'm1',
      entity_id: 'n1',
      capture_id: 'f1',
      episode_id: 'e1',
      role: 'chat',
      ts: '2026-12-17T05:05:00Z',
      ...built,
    },
    {
      id: 'm0',
      entity_id: 'n1',
      capture_id: 'f0',
      episode_id: null,
      role: 'email',
      ts: '2026-12-10T05:00:00Z',
      ...built,
    },
  ],
  commitments: [
    {
      id: 'k1',
      text: 'Send the invoice to Priya',
      direction: 'i_owe',
      counterparty: 'Priya Sharma',
      due_text: 'Friday',
      due_ts: null,
      quote: 'I will send the invoice on Friday',
      capture_id: 'f1',
      status: 'done',
      created_ts: '2026-12-17T05:05:00Z',
      ...built,
    },
    {
      id: 'k2',
      text: 'Review PR 42',
      direction: 'i_owe',
      counterparty: null,
      due_text: null,
      due_ts: null,
      quote: 'please review PR 42',
      capture_id: 'f1',
      status: 'open',
      created_ts: '2026-12-17T05:06:00Z',
      ...built,
    },
  ],
  commitment_events: [
    {
      id: 'v1',
      commitment_id: 'k1',
      ts: '2026-12-17T05:05:00Z',
      kind: 'opened',
      evidence_capture_id: 'f1',
      by: 'model',
    },
    {
      id: 'v2',
      commitment_id: 'k1',
      ts: '2026-12-18T05:00:00Z',
      kind: 'done',
      evidence_capture_id: null,
      by: 'owner',
    },
  ],
  facts: [
    {
      id: 'x1',
      kind: 'decision',
      text: 'Use pg_trgm instead of embeddings',
      quote: 'no embeddings in v1',
      capture_id: 'f2',
      valid_from: '2026-12-17T06:05:00Z',
      valid_to: null,
      ...built,
    },
  ],
} as const

export type Seeded = { q: Query; sandbox: Query; now: () => Date; close: () => Promise<void> }

export async function memoryDb(seed = true): Promise<Seeded> {
  const db = await PGlite.create({ extensions: { pg_trgm } })
  const q: Query = async (text, params) => {
    if (params === undefined)
      return ((await db.exec(text)).at(-1)?.rows ?? []) as Record<string, unknown>[]
    return (await db.query(text, params)).rows as Record<string, unknown>[]
  }
  const sandbox: Query = async (text, params) => {
    await db.exec('BEGIN READ ONLY; SET LOCAL statement_timeout = 3000')
    try {
      return (await db.query(text, params)).rows as Record<string, unknown>[]
    } finally {
      await db.exec('ROLLBACK')
    }
  }
  await migrate(q)
  if (seed) {
    for (const [table, rows] of Object.entries(SEED)) {
      await upsertRows(q, table as Parameters<typeof upsertRows>[1], rows)
    }
  }
  return { q, sandbox, now: () => NOW, close: () => db.close() }
}
