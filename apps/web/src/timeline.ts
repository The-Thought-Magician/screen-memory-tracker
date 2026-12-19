import type { Query } from '@smt/db'
import { dayBounds, logicalDay } from '@smt/db/time'
import { iso } from './clock.ts'

export const DEFAULT_OFFSET_MIN = 330
const TICK_MS = 2 * 60_000
const SLACK_MS = 60_000
const MIN_GAP_MS = 4 * 60_000
const HOUR_MS = 3_600_000

export type Block = {
  kind: 'card' | 'episode'
  id: string
  title: string
  category: string
  summary: string
  start: string
  end: string
  frame_id: string | null
}

export type Gap = { kind: 'gap'; reason: string; start: string; end: string }

export type TickPoint = { ts: string; state: 'active' | 'idle' | 'locked' | 'paused' }
export type CoverageSpan = { from: string; to: string | null; kind: string }

export type DayView = {
  day: string
  offset: number
  from: string
  to: string
  source: 'cards' | 'episodes'
  items: (Block | Gap)[]
}

const COVERAGE_LABEL: Record<string, string> = {
  asleep: 'asleep',
  agent_down: 'agent down',
  paused: 'paused',
  quota_paused: 'analysis paused',
}

function missingReason(startMs: number, endMs: number, coverage: CoverageSpan[]): string {
  const hit = coverage.find(
    (c) => Date.parse(c.from) < endMs && (c.to === null || Date.parse(c.to) > startMs),
  )
  return (hit && COVERAGE_LABEL[hit.kind]) ?? 'no ticks'
}

export function findGaps(
  ticks: TickPoint[],
  coverage: CoverageSpan[],
  from: string,
  to: string,
): Gap[] {
  const out: Gap[] = []
  const windowEnd = Date.parse(to)
  const push = (reason: string, startMs: number, endMs: number) => {
    const end = Math.min(endMs, windowEnd)
    if (end - startMs >= MIN_GAP_MS) {
      out.push({
        kind: 'gap',
        reason,
        start: new Date(startMs).toISOString(),
        end: new Date(end).toISOString(),
      })
    }
  }
  if (ticks.length === 0) {
    push(missingReason(Date.parse(from), windowEnd, coverage), Date.parse(from), windowEnd)
    return out
  }
  let run: { reason: string; start: number; end: number } | null = null
  const flush = () => {
    if (run) push(run.reason, run.start, run.end)
    run = null
  }
  let prevEnd: number | null = null
  for (const t of ticks) {
    const start = Date.parse(t.ts)
    if (prevEnd !== null && start - prevEnd > SLACK_MS) {
      flush()
      push(missingReason(prevEnd, start, coverage), prevEnd, start)
    }
    if (t.state === 'active') {
      flush()
    } else if (run && run.reason === t.state) {
      run.end = start + TICK_MS
    } else {
      flush()
      run = { reason: t.state, start, end: start + TICK_MS }
    }
    prevEnd = start + TICK_MS
  }
  flush()
  return out
}

export function arrange(blocks: Block[], gaps: Gap[]): (Block | Gap)[] {
  return [...blocks, ...gaps].sort(
    (a, b) => Date.parse(a.start) - Date.parse(b.start) || (a.kind === 'gap' ? 1 : -1),
  )
}

export function covers(item: Block | Gap, at: string): boolean {
  const t = Date.parse(at)
  return Date.parse(item.start) <= t && t < Date.parse(item.end)
}

export async function dayOffset(q: Query, day: string): Promise<number> {
  const { from, to } = dayBounds(day, DEFAULT_OFFSET_MIN)
  const rows = await q(
    "SELECT tz_offset_min FROM ticks WHERE ts >= $1::timestamptz - interval '12 hours' AND ts < $2::timestamptz + interval '12 hours' ORDER BY ts DESC LIMIT 1",
    [from, to],
  )
  return rows[0] ? Number(rows[0].tz_offset_min) : DEFAULT_OFFSET_MIN
}

export function today(now: Date, offset = DEFAULT_OFFSET_MIN): string {
  return logicalDay(now.toISOString(), offset)
}

const firstOf = (v: unknown) => (Array.isArray(v) && typeof v[0] === 'string' ? v[0] : null)

export async function loadDay(q: Query, day: string): Promise<DayView> {
  const offset = await dayOffset(q, day)
  const { from, to } = dayBounds(day, offset)
  const [ticks, cards, episodes, coverage] = await Promise.all([
    q('SELECT ts, state FROM ticks WHERE ts >= $1 AND ts < $2 ORDER BY ts', [from, to]),
    q(
      `SELECT id, title, category, summary, start_ts, end_ts, frame_ids
       FROM cards WHERE start_ts < $2 AND end_ts > $1 ORDER BY start_ts`,
      [from, to],
    ),
    q(
      `SELECT id, title, kind, summary, start_ts, end_ts, capture_ids
       FROM episodes WHERE start_ts < $2 AND end_ts > $1 ORDER BY start_ts`,
      [from, to],
    ),
    q(
      `SELECT from_ts, to_ts, kind FROM coverage
       WHERE from_ts < $2 AND (to_ts IS NULL OR to_ts > $1) ORDER BY from_ts`,
      [from, to],
    ),
  ])
  const useEpisodes = episodes.length > 0
  const blocks: Block[] = useEpisodes
    ? episodes.map((r) => ({
        kind: 'episode',
        id: String(r.id),
        title: String(r.title),
        category: String(r.kind),
        summary: String(r.summary),
        start: iso(r.start_ts),
        end: iso(r.end_ts),
        frame_id: firstOf(r.capture_ids),
      }))
    : cards.map((r) => ({
        kind: 'card',
        id: String(r.id),
        title: String(r.title),
        category: String(r.category),
        summary: String(r.summary),
        start: iso(r.start_ts),
        end: iso(r.end_ts),
        frame_id: firstOf(r.frame_ids),
      }))
  const gaps = findGaps(
    ticks.map((r) => ({ ts: iso(r.ts), state: r.state as TickPoint['state'] })),
    coverage.map((r) => ({
      from: iso(r.from_ts),
      to: r.to_ts === null ? null : iso(r.to_ts),
      kind: String(r.kind),
    })),
    from,
    to,
  )
  return {
    day,
    offset,
    from,
    to,
    source: useEpisodes ? 'episodes' : 'cards',
    items: arrange(blocks, gaps),
  }
}

export const minutes = (a: string, b: string): number =>
  Math.round(((Date.parse(b) - Date.parse(a)) / HOUR_MS) * 60)
