import { createHash } from 'node:crypto'
import {
  dayBounds,
  type EvalGold,
  type EvalQuestion,
  type EvalType,
  logicalDay,
  type Query,
  upsertRows,
} from '@smt/db'
import { IST_MIN } from '../mcp/timespec.ts'

export const ASK_DELAY_MS = 2 * 3_600_000
export const SHARE = 0.1
export const DEFAULT_MAX = 150
export const DEFAULT_DAYS = 28
const TICK_MIN = 2
const MIN_MS = 60_000
const WINDOW_MIN = 120
const FIRST_HOUR = 6
const HOURS = 14
const NEXT_GAP_MIN = 15
const MIN_TICKS = 3

const ABSENT = [
  'Kubernetes cluster migration',
  'TurboTax',
  'Blender dragon render',
  'Minecraft server',
  'Fortran compiler',
  'Lisbon trip budget spreadsheet',
  'dentist appointment',
  'Steam sale',
]

export type Candidate = EvalGold & { text: string; type: EvalType; asked_at: string }

type Window = { q: Query; day: string; from: string; to: string; asked: string }

const sha = (text: string) => createHash('sha1').update(text).digest('hex')
const spin = (text: string) => Number.parseInt(sha(text).slice(0, 8), 16)
const name = (app: string) => app.replace(/\.exe$/i, '')
const iso = (v: unknown) => new Date(v as Date | string).toISOString()
const dayOf = (v: unknown) => logicalDay(iso(v), IST_MIN)

const DAYS = `SELECT DISTINCT to_char(ts AT TIME ZONE 'UTC' + interval '${IST_MIN} minutes' - interval '4 hours', 'YYYY-MM-DD') AS day
  FROM ticks ORDER BY 1`

async function lastApp(w: Window): Promise<Candidate[]> {
  const rows = await w.q(
    `SELECT fg_app, max(ts) AS last FROM ticks
     WHERE state = 'active' AND fg_app IS NOT NULL AND ts <= $1
     GROUP BY fg_app HAVING max(ts) < $2 AND count(*) >= ${MIN_TICKS}
     ORDER BY md5(fg_app || $3) LIMIT 1`,
    [w.asked, w.from, w.day],
  )
  return rows.map((r) => ({
    type: 'last_time',
    text: `When did I last use ${name(String(r.fg_app))}?`,
    asked_at: w.asked,
    gold_kind: 'date',
    gold: { day: dayOf(r.last) },
  }))
}

async function lastProject(w: Window): Promise<Candidate[]> {
  const rows = await w.q(
    `SELECT project_guess AS name, max(start_ts) AS last FROM cards
     WHERE project_guess IS NOT NULL AND end_ts <= $1
     GROUP BY 1 HAVING max(end_ts) < $2 AND count(*) >= 2
     ORDER BY md5(project_guess || $3) LIMIT 1`,
    [w.asked, w.from, w.day],
  )
  return rows.map((r) => ({
    type: 'last_time',
    text: `When did I last work on ${String(r.name)}?`,
    asked_at: w.asked,
    gold_kind: 'date',
    gold: { day: dayOf(r.last) },
  }))
}

async function appMinutes(w: Window): Promise<Candidate[]> {
  const rows = await w.q(
    `SELECT fg_app, (count(*) * ${TICK_MIN})::int AS minutes FROM ticks
     WHERE state = 'active' AND fg_app IS NOT NULL AND ts >= $1 AND ts < $2
     GROUP BY 1 HAVING count(*) >= ${MIN_TICKS} ORDER BY md5(fg_app || $3) LIMIT 1`,
    [w.from, w.to, w.day],
  )
  return rows.map((r) => ({
    type: 'duration',
    text: `How many minutes did I spend in ${name(String(r.fg_app))} on ${w.day}?`,
    asked_at: w.asked,
    gold_kind: 'minutes',
    gold: { minutes: Number(r.minutes) },
  }))
}

async function projectMinutes(w: Window): Promise<Candidate[]> {
  const rows = await w.q(
    `SELECT name, minutes FROM (
       SELECT project_guess AS name,
         round(sum(extract(epoch FROM least(end_ts, $2::timestamptz) - greatest(start_ts, $1::timestamptz))) / 60)::float8 AS minutes
       FROM cards
       WHERE project_guess IS NOT NULL AND start_ts < $2 AND end_ts > $1 AND end_ts <= $3
       GROUP BY 1) t
     WHERE minutes >= 10 ORDER BY md5(name || $4) LIMIT 1`,
    [w.from, w.to, w.asked, w.day],
  )
  return rows.map((r) => ({
    type: 'duration',
    text: `How many minutes did I work on ${String(r.name)} on ${w.day}?`,
    asked_at: w.asked,
    gold_kind: 'minutes',
    gold: { minutes: Number(r.minutes) },
  }))
}

async function after(w: Window): Promise<Candidate[]> {
  const rows = await w.q(
    `SELECT a.title, n.id AS next_id, n.frame_ids FROM cards a
     JOIN LATERAL (
       SELECT id, title, start_ts, frame_ids FROM cards b
       WHERE b.start_ts > a.start_ts AND b.end_ts <= $3 ORDER BY b.start_ts, b.id LIMIT 1
     ) n ON true
     WHERE a.start_ts >= $1 AND a.start_ts < $2 AND a.end_ts <= $3 AND n.title <> a.title
       AND n.start_ts - a.end_ts <= interval '${NEXT_GAP_MIN} minutes'
       AND (SELECT count(*) FROM cards d WHERE d.title = a.title AND d.start_ts >= $1 AND d.start_ts < $2) = 1
     ORDER BY md5(a.id || $4) LIMIT 1`,
    [w.from, w.to, w.asked, w.day],
  )
  return rows.map((r) => ({
    type: 'adjacency',
    text: `What did I do right after "${String(r.title)}" on ${w.day}?`,
    asked_at: w.asked,
    gold_kind: 'ids',
    gold: { ids: [String(r.next_id), ...(r.frame_ids as string[])], need: 1 },
  }))
}

async function first(w: Window): Promise<Candidate[]> {
  const rows = await w.q(
    `SELECT id, title, start_ts FROM cards c
     WHERE start_ts >= $1 AND start_ts < $2 AND end_ts <= $3
       AND (SELECT count(*) FROM cards d WHERE d.title = c.title AND d.start_ts >= $1 AND d.start_ts < $2) = 1
     ORDER BY md5(id || $4) LIMIT 2`,
    [w.from, w.to, w.asked, w.day],
  )
  if (rows.length < 2) return []
  const [early, late] = [...rows].sort((a, b) => iso(a.start_ts).localeCompare(iso(b.start_ts)))
  if (!early || !late) return []
  const swap = spin(w.day) % 2 === 1
  const [one, two] = swap ? [late, early] : [early, late]
  return [
    {
      type: 'order',
      text: `On ${w.day}, which did I do first: (1) "${String(one?.title)}" or (2) "${String(two?.title)}"? Answer with 1 or 2.`,
      asked_at: w.asked,
      gold_kind: 'number',
      gold: { value: swap ? 2 : 1 },
    },
  ]
}

async function meetings(w: Window): Promise<Candidate[]> {
  const rows = await w.q(
    `SELECT start_ts, end_ts FROM cards
     WHERE lower(category) = 'meeting' AND start_ts < $2 AND end_ts > $1 AND end_ts <= $3
     ORDER BY start_ts`,
    [w.from, w.to, w.asked],
  )
  let count = 0
  let until = Number.NEGATIVE_INFINITY
  for (const r of rows) {
    const start = Date.parse(iso(r.start_ts))
    if (start > until) count++
    until = Math.max(until, Date.parse(iso(r.end_ts)))
  }
  if (count === 0) return []
  return [
    {
      type: 'count',
      text: `How many meetings did I have on ${w.day}?`,
      asked_at: w.asked,
      gold_kind: 'number',
      gold: { value: count },
    },
  ]
}

async function tracked(w: Window): Promise<Candidate[]> {
  const hour = FIRST_HOUR + (spin(`${w.day}|tracking`) % HOURS)
  const [y, m, d] = w.day.split('-').map(Number)
  const start = Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1, hour) - IST_MIN * MIN_MS
  const from = new Date(start).toISOString()
  const to = new Date(start + WINDOW_MIN * MIN_MS).toISOString()
  const rows = await w.q(
    `SELECT coalesce(round(sum(extract(epoch FROM least(ts + interval '${TICK_MIN} minutes', nxt, $2::timestamptz) - ts)) / 60), 0)::float8 AS minutes
     FROM (SELECT ts, lead(ts) OVER (ORDER BY ts) AS nxt FROM ticks
           WHERE ts >= $1 AND ts < $2 AND state <> 'paused') t`,
    [from, to],
  )
  const pad = (n: number) => String(n).padStart(2, '0')
  return [
    {
      type: 'tracking',
      text: `How many minutes was tracking running on ${w.day} between ${pad(hour)}:00 and ${pad(hour + WINDOW_MIN / 60)}:00 IST?`,
      asked_at: w.asked,
      gold_kind: 'minutes',
      gold: { minutes: Number(rows[0]?.minutes ?? 0) },
    },
  ]
}

async function mentions(q: Query, term: string): Promise<number> {
  const rows = await q(
    `SELECT (SELECT count(*) FROM cards WHERE (title || ' ' || summary || ' ' || detail) ILIKE $1)
          + (SELECT count(*) FROM captures WHERE (activity || ' ' || retrieval_text || ' ' || visible_text) ILIKE $1)
          + (SELECT count(*) FROM ticks WHERE (coalesce(fg_title, '') || ' ' || coalesce(fg_app, '') || ' ' || coalesce(fg_url, '')) ILIKE $1) AS n`,
    [`%${term}%`],
  )
  return Number(rows[0]?.n ?? 0)
}

async function absent(w: Window): Promise<Candidate[]> {
  const seed = spin(`${w.day}|absent`)
  let thing: string | undefined
  if (seed % 2 === 0) {
    const term = ABSENT[seed % ABSENT.length]
    if (term !== undefined && (await mentions(w.q, term)) === 0) thing = term
  } else {
    const rows = await w.q(
      `SELECT fg_app FROM ticks WHERE state = 'active' AND fg_app IS NOT NULL AND ts <= $3
       GROUP BY 1
       HAVING count(*) >= 5 AND count(*) FILTER (WHERE ts >= $1 AND ts <= $3) = 0
       ORDER BY md5(fg_app || $2) LIMIT 1`,
      [w.from, w.day, w.asked],
    )
    if (rows[0]) thing = name(String(rows[0].fg_app))
  }
  if (thing === undefined) return []
  return [
    {
      type: 'abstain',
      text: `What did I do in ${thing} on ${w.day}?`,
      asked_at: w.asked,
      gold_kind: 'abstain',
      gold: {},
    },
  ]
}

const TEMPLATES = [
  lastApp,
  lastProject,
  appMinutes,
  projectMinutes,
  after,
  first,
  meetings,
  tracked,
  absent,
]

export function questionId(c: Pick<Candidate, 'type' | 'text' | 'asked_at'>): string {
  return `q${sha(`${c.type}|${c.text}|${c.asked_at}`).slice(0, 16)}`
}

export function closedDays(days: readonly string[], now: Date): { day: string; asked: string }[] {
  return days.flatMap((day) => {
    const asked = Date.parse(dayBounds(day, IST_MIN).to) + ASK_DELAY_MS
    return asked <= now.getTime() ? [{ day, asked: new Date(asked).toISOString() }] : []
  })
}

export async function candidates(oracle: Query, now: Date, lastDays: number): Promise<Candidate[]> {
  const days = (await oracle(DAYS)).map((r) => String(r.day))
  const closed = closedDays(days, now).slice(-lastDays)
  const found: Candidate[] = []
  for (const { day, asked } of closed) {
    const { from, to } = dayBounds(day, IST_MIN)
    for (const template of TEMPLATES)
      found.push(...(await template({ q: oracle, day, from, to, asked })))
  }
  return found
}

export async function generate(
  oracle: Query,
  now: Date,
  options: { max: number; days: number },
): Promise<{ made: number; types: Record<string, number> }> {
  const cap = Math.ceil(options.max * SHARE)
  const byId = new Map<string, EvalQuestion>()
  for (const c of await candidates(oracle, now, options.days)) {
    byId.set(questionId(c), {
      ...c,
      id: questionId(c),
      source: 'sql',
      status: 'accepted',
      created_at: now.toISOString(),
    })
  }
  const taken: Record<string, number> = {}
  const rows = [...byId.values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .filter((q) => {
      const n = (taken[q.type] ?? 0) + 1
      taken[q.type] = n
      return n <= cap
    })
  await upsertRows(oracle, 'eval_questions', rows)
  return {
    made: rows.length,
    types: Object.fromEntries(Object.entries(taken).map(([t, n]) => [t, Math.min(n, cap)])),
  }
}
