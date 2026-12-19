import type {
  Capture,
  Card,
  CommitmentCandidate,
  Coverage,
  CoverageKind,
  Project,
  ProjectRule,
  Query,
  Row,
  Tick,
  TickState,
} from '@smt/db'

export type Seen = Pick<
  Capture,
  | 'frame_id'
  | 'ts'
  | 'activity'
  | 'apps'
  | 'documents'
  | 'urls'
  | 'people'
  | 'queries'
  | 'action_items'
  | 'promises'
>

export type Loaded = {
  ticks: Tick[]
  coverage: Coverage[]
  cards: Card[]
  captures: Seen[]
  rules: ProjectRule[]
  projects: Project[]
}

const iso = (v: unknown): string =>
  v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString()
const isoOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : iso(v))
const text = (v: unknown): string => String(v ?? '')
const textOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])

function promises(v: unknown): CommitmentCandidate[] {
  if (!Array.isArray(v)) return []
  return v.flatMap((p: Record<string, unknown>) =>
    typeof p?.text === 'string' && typeof p.quote === 'string'
      ? [
          {
            text: p.text,
            direction: p.direction === 'owed_to_me' ? ('owed_to_me' as const) : ('i_owe' as const),
            counterparty: textOrNull(p.counterparty),
            due_text: textOrNull(p.due_text),
            quote: p.quote,
          },
        ]
      : [],
  )
}

const tick = (r: Row): Tick => ({
  id: text(r.id),
  ts: iso(r.ts),
  tz_offset_min: Number(r.tz_offset_min),
  state: text(r.state) as TickState,
  idle_sec: Number(r.idle_sec),
  fg_monitor: r.fg_monitor === null ? null : Number(r.fg_monitor),
  fg_app: textOrNull(r.fg_app),
  fg_title: textOrNull(r.fg_title),
  fg_url: textOrNull(r.fg_url),
  changed: Boolean(r.changed),
  frame_ids: list(r.frame_ids),
})

const card = (r: Row): Card => ({
  id: text(r.id),
  batch_id: text(r.batch_id),
  start_ts: iso(r.start_ts),
  end_ts: iso(r.end_ts),
  category: text(r.category),
  title: text(r.title),
  summary: text(r.summary),
  detail: text(r.detail),
  apps: list(r.apps),
  project_guess: textOrNull(r.project_guess),
  frame_ids: list(r.frame_ids),
  prompt_version: text(r.prompt_version),
  model: text(r.model),
  built_at: iso(r.built_at),
})

const seen = (r: Row): Seen => ({
  frame_id: text(r.frame_id),
  ts: iso(r.ts),
  activity: text(r.activity),
  apps: list(r.apps),
  documents: list(r.documents),
  urls: list(r.urls),
  people: list(r.people),
  queries: list(r.queries),
  action_items: list(r.action_items),
  promises: promises(r.promises),
})

const project = (r: Row): Project => ({
  id: text(r.id),
  name: text(r.name),
  aliases: list(r.aliases),
  repo_paths: list(r.repo_paths),
  ticket_prefixes: list(r.ticket_prefixes),
  url_hosts: list(r.url_hosts),
  summary: textOrNull(r.summary),
  source_ids: list(r.source_ids),
  prompt_version: text(r.prompt_version),
  model: text(r.model),
  built_at: iso(r.built_at),
})

export async function load(q: Query, from: string, to: string): Promise<Loaded> {
  const [ticks, coverage, cards, captures, rules, projects] = await Promise.all([
    q('SELECT * FROM ticks WHERE ts >= $1 AND ts < $2 ORDER BY ts, id', [from, to]),
    q(
      'SELECT * FROM coverage WHERE from_ts < $2 AND (to_ts IS NULL OR to_ts > $1) ORDER BY from_ts',
      [from, to],
    ),
    q(
      `SELECT id, batch_id, start_ts, end_ts, category, title, summary, detail, apps, project_guess,
        frame_ids, prompt_version, model, built_at
       FROM cards WHERE end_ts > $1 AND start_ts < $2 ORDER BY start_ts, id`,
      [from, to],
    ),
    q(
      `SELECT frame_id, ts, activity, apps, documents, urls, people, queries, action_items, promises
       FROM captures WHERE ts >= $1 AND ts < $2 ORDER BY ts, frame_id`,
      [from, to],
    ),
    q('SELECT * FROM project_rules ORDER BY created_at, id'),
    q('SELECT * FROM projects ORDER BY id'),
  ])
  return {
    ticks: ticks.map(tick),
    coverage: coverage.map((r) => ({
      id: text(r.id),
      from_ts: iso(r.from_ts),
      to_ts: isoOrNull(r.to_ts),
      kind: text(r.kind) as CoverageKind,
    })),
    cards: cards.map(card),
    captures: captures.map(seen),
    rules: rules.map((r) => ({
      id: text(r.id),
      project_id: text(r.project_id),
      kind: text(r.kind) as ProjectRule['kind'],
      pattern: text(r.pattern),
      created_at: iso(r.created_at),
    })),
    projects: projects.map(project),
  }
}

export async function guessCounts(
  q: Query,
  guesses: readonly string[],
): Promise<Map<string, number>> {
  if (guesses.length === 0) return new Map()
  const rows = await q(
    `SELECT lower(btrim(project_guess)) AS guess, count(*)::int AS n FROM cards
     WHERE lower(btrim(project_guess)) = ANY($1::text[]) GROUP BY 1`,
    [guesses],
  )
  return new Map(rows.map((r) => [text(r.guess), Number(r.n)]))
}

export async function latestOffset(q: Query, before: string): Promise<number | null> {
  const rows = await q('SELECT tz_offset_min FROM ticks WHERE ts < $1 ORDER BY ts DESC LIMIT 1', [
    before,
  ])
  return rows[0] ? Number(rows[0].tz_offset_min) : null
}
