import type { Query } from './query.ts'
import type {
  Answer,
  Batch,
  CallLedger,
  Capture,
  Card,
  Commitment,
  CommitmentEvent,
  Coverage,
  Day,
  Entity,
  EntityAlias,
  Episode,
  EvalQuestion,
  EvalResult,
  EvalRun,
  Fact,
  Frame,
  Mention,
  Project,
  ProjectRule,
  Question,
  Tick,
  Week,
} from './rows.ts'

type Kind = 'v' | 'arr' | 'json'
type Shape<T> = { [K in keyof T]-?: Kind }

type Spec = {
  cols: Record<string, Kind>
  key: string
  update: readonly string[] | null
}

function spec<T>(
  cols: Shape<T>,
  key: keyof T & string,
  update: readonly (keyof T & string)[] | null,
): Spec {
  return { cols, key, update }
}

const prov = { source_ids: 'arr', prompt_version: 'v', model: 'v', built_at: 'v' } as const

export const specs = {
  ticks: spec<Tick>(
    {
      id: 'v',
      ts: 'v',
      tz_offset_min: 'v',
      state: 'v',
      idle_sec: 'v',
      fg_monitor: 'v',
      fg_app: 'v',
      fg_title: 'v',
      fg_url: 'v',
      changed: 'v',
      frame_ids: 'arr',
    },
    'id',
    null,
  ),
  coverage: spec<Coverage>({ id: 'v', from_ts: 'v', to_ts: 'v', kind: 'v' }, 'id', ['to_ts']),
  frames: spec<Frame>(
    {
      id: 'v',
      tick_id: 'v',
      ts: 'v',
      monitor: 'v',
      focused: 'v',
      width: 'v',
      height: 'v',
      path: 'v',
      sha1: 'v',
    },
    'id',
    null,
  ),
  batches: spec<Batch>(
    {
      id: 'v',
      from_ts: 'v',
      to_ts: 'v',
      frame_ids: 'arr',
      status: 'v',
      attempts: 'v',
      error: 'v',
      prompt_version: 'v',
      model: 'v',
    },
    'id',
    ['status', 'attempts', 'error'],
  ),
  cards: spec<Card>(
    {
      id: 'v',
      batch_id: 'v',
      start_ts: 'v',
      end_ts: 'v',
      category: 'v',
      title: 'v',
      summary: 'v',
      detail: 'v',
      apps: 'arr',
      project_guess: 'v',
      frame_ids: 'arr',
      prompt_version: 'v',
      model: 'v',
      built_at: 'v',
    },
    'id',
    [
      'batch_id',
      'start_ts',
      'end_ts',
      'category',
      'title',
      'summary',
      'detail',
      'apps',
      'project_guess',
      'frame_ids',
      'prompt_version',
      'model',
      'built_at',
    ],
  ),
  captures: spec<Capture>(
    {
      frame_id: 'v',
      batch_id: 'v',
      ts: 'v',
      activity: 'v',
      apps: 'arr',
      documents: 'arr',
      urls: 'arr',
      people: 'arr',
      queries: 'arr',
      action_items: 'arr',
      promises: 'json',
      visible_text: 'v',
      retrieval_text: 'v',
      keywords: 'arr',
      capture_quality: 'v',
      confidence: 'v',
    },
    'frame_id',
    null,
  ),
  call_ledger: spec<CallLedger>(
    {
      id: 'v',
      ts: 'v',
      purpose: 'v',
      ref_id: 'v',
      model: 'v',
      ok: 'v',
      input_tokens: 'v',
      output_tokens: 'v',
      duration_ms: 'v',
      error: 'v',
    },
    'id',
    null,
  ),
  episodes: spec<Episode>(
    {
      id: 'v',
      start_ts: 'v',
      end_ts: 'v',
      active_min: 'v',
      wall_min: 'v',
      key: 'v',
      kind: 'v',
      capture_ids: 'arr',
      interruptions: 'v',
      project_id: 'v',
      title: 'v',
      summary: 'v',
      retrieval_text: 'v',
      ...prov,
    },
    'id',
    [
      'start_ts',
      'end_ts',
      'active_min',
      'wall_min',
      'key',
      'kind',
      'capture_ids',
      'interruptions',
      'project_id',
      'title',
      'summary',
      'retrieval_text',
      'source_ids',
      'prompt_version',
      'model',
      'built_at',
    ],
  ),
  days: spec<Day>({ id: 'v', metrics: 'json', digest: 'v', open_loops: 'arr', ...prov }, 'id', [
    'metrics',
    'digest',
    'open_loops',
    'source_ids',
    'prompt_version',
    'model',
    'built_at',
  ]),
  weeks: spec<Week>(
    { id: 'v', start_day: 'v', metrics: 'json', deltas: 'json', digest: 'v', ...prov },
    'id',
    [
      'start_day',
      'metrics',
      'deltas',
      'digest',
      'source_ids',
      'prompt_version',
      'model',
      'built_at',
    ],
  ),
  projects: spec<Project>(
    {
      id: 'v',
      name: 'v',
      aliases: 'arr',
      repo_paths: 'arr',
      ticket_prefixes: 'arr',
      url_hosts: 'arr',
      summary: 'v',
      ...prov,
    },
    'id',
    [
      'name',
      'aliases',
      'repo_paths',
      'ticket_prefixes',
      'url_hosts',
      'summary',
      'source_ids',
      'prompt_version',
      'model',
      'built_at',
    ],
  ),
  project_rules: spec<ProjectRule>(
    { id: 'v', project_id: 'v', kind: 'v', pattern: 'v', created_at: 'v' },
    'id',
    ['project_id', 'kind', 'pattern'],
  ),
  entities: spec<Entity>(
    { id: 'v', type: 'v', name: 'v', first_seen: 'v', last_seen: 'v', ...prov },
    'id',
    ['name', 'first_seen', 'last_seen', 'source_ids', 'prompt_version', 'model', 'built_at'],
  ),
  entity_aliases: spec<EntityAlias>(
    { id: 'v', entity_id: 'v', alias: 'v', source: 'v', valid_from: 'v' },
    'id',
    null,
  ),
  mentions: spec<Mention>(
    {
      id: 'v',
      entity_id: 'v',
      capture_id: 'v',
      episode_id: 'v',
      role: 'v',
      ts: 'v',
      ...prov,
    },
    'id',
    ['episode_id', 'role', 'source_ids', 'prompt_version', 'model', 'built_at'],
  ),
  commitments: spec<Commitment>(
    {
      id: 'v',
      text: 'v',
      direction: 'v',
      counterparty: 'v',
      due_text: 'v',
      due_ts: 'v',
      quote: 'v',
      capture_id: 'v',
      status: 'v',
      created_ts: 'v',
      ...prov,
    },
    'id',
    [
      'text',
      'counterparty',
      'due_text',
      'due_ts',
      'status',
      'source_ids',
      'prompt_version',
      'model',
      'built_at',
    ],
  ),
  commitment_events: spec<CommitmentEvent>(
    {
      id: 'v',
      commitment_id: 'v',
      ts: 'v',
      kind: 'v',
      evidence_capture_id: 'v',
      by: 'v',
    },
    'id',
    null,
  ),
  facts: spec<Fact>(
    {
      id: 'v',
      kind: 'v',
      text: 'v',
      quote: 'v',
      capture_id: 'v',
      valid_from: 'v',
      valid_to: 'v',
      ...prov,
    },
    'id',
    ['valid_to', 'source_ids', 'prompt_version', 'model', 'built_at'],
  ),
  questions: spec<Question>({ id: 'v', asked_at: 'v', text: 'v', as_of: 'v' }, 'id', null),
  answers: spec<Answer>(
    {
      id: 'v',
      question_id: 'v',
      answered_at: 'v',
      text: 'v',
      plan: 'json',
      tool_calls: 'json',
      cited_ids: 'arr',
      input_tokens: 'v',
      output_tokens: 'v',
      latency_ms: 'v',
      rating: 'v',
      model: 'v',
      prompt_version: 'v',
    },
    'id',
    ['rating'],
  ),
  eval_questions: spec<EvalQuestion>(
    {
      id: 'v',
      text: 'v',
      type: 'v',
      asked_at: 'v',
      gold: 'json',
      gold_kind: 'v',
      source: 'v',
      status: 'v',
      created_at: 'v',
    },
    'id',
    null,
  ),
  eval_runs: spec<EvalRun>({ id: 'v', started_at: 'v', variants: 'arr', summary: 'json' }, 'id', [
    'summary',
  ]),
  eval_results: spec<EvalResult>(
    {
      id: 'v',
      run_id: 'v',
      variant: 'v',
      question_id: 'v',
      answer_text: 'v',
      cited_ids: 'arr',
      dropped: 'v',
      input_tokens: 'v',
      output_tokens: 'v',
      turns: 'v',
      latency_ms: 'v',
      score: 'v',
      correct: 'v',
      grader: 'v',
      created_at: 'v',
    },
    'id',
    ['score', 'correct', 'grader'],
  ),
} satisfies Record<string, Spec>

export type TableName = keyof typeof specs

const MAX_PARAMS = 60_000
const CAST = { v: '', arr: '::text[]', json: '::jsonb' } as const

export async function upsertRows(
  q: Query,
  table: TableName,
  rows: readonly object[],
): Promise<number> {
  const s = specs[table] as Spec | undefined
  if (!s) throw new RangeError(`table not allowed: ${table}`)
  if (rows.length === 0) return 0
  const names = Object.keys(s.cols)
  const kinds = Object.values(s.cols)
  const records = dedupe(rows as readonly Record<string, unknown>[], s)
  const per = Math.floor(MAX_PARAMS / names.length)
  const conflict = s.update
    ? `DO UPDATE SET ${s.update.map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`
    : 'DO NOTHING'
  for (let i = 0; i < records.length; i += per) {
    const params: unknown[] = []
    const groups = records.slice(i, i + per).map((row) => {
      const marks = names.map((name, c) => {
        const value = row[name] ?? null
        const kind = kinds[c] ?? 'v'
        params.push(kind === 'json' && value !== null ? JSON.stringify(value) : value)
        return `$${params.length}${CAST[kind]}`
      })
      return `(${marks.join(', ')})`
    })
    await q(
      `INSERT INTO ${table} (${names.join(', ')}) VALUES ${groups.join(', ')} ON CONFLICT (${s.key}) ${conflict}`,
      params,
    )
  }
  return records.length
}

function dedupe(rows: readonly Record<string, unknown>[], s: Spec): Record<string, unknown>[] {
  const byKey = new Map<unknown, Record<string, unknown>>()
  for (const row of rows) {
    const key = row[s.key]
    if (!s.update && byKey.has(key)) continue
    byKey.set(key, row)
  }
  return [...byKey.values()]
}
