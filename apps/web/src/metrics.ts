import type { Query } from '@smt/db'
import { dayBounds } from '@smt/db/time'
import { isDay, shiftDay } from './clock.ts'
import { DEFAULT_OFFSET_MIN } from './timeline.ts'

export const FOCUS_CATEGORIES = ['Work', 'Coding', 'Writing', 'Research', 'Design']

const TICK_MIN = 2
const MAX_DAYS = 92
const TOP_APPS = 10

export type DayMetrics = {
  day: string
  active_min: number
  focus_min: number
  switches: number
}

export type Metrics = {
  from: string
  to: string
  days: DayMetrics[]
  apps: { app: string; active_min: number }[]
  totals: { active_min: number; focus_min: number; switches: number }
}

export function dayRange(from: string, to: string): string[] {
  if (!isDay(from) || !isDay(to) || from > to) throw new RangeError('invalid day range')
  const days: string[] = []
  for (let d = from; d <= to; d = shiftDay(d, 1)) {
    days.push(d)
    if (days.length > MAX_DAYS) throw new RangeError(`range is longer than ${MAX_DAYS} days`)
  }
  return days
}

const WINDOWS = `win AS (
  SELECT * FROM jsonb_to_recordset($1::jsonb) AS w(day text, ws timestamptz, we timestamptz)
)`

const MINUTES_SQL = `
WITH ${WINDOWS}
SELECT win.day,
  (count(t.id) FILTER (WHERE t.state = 'active'))::int AS active_ticks,
  (count(t.id) FILTER (WHERE t.state = 'active' AND f.hit))::int AS focus_ticks
FROM win
LEFT JOIN ticks t ON t.ts >= win.ws AND t.ts < win.we
LEFT JOIN LATERAL (
  SELECT true AS hit FROM cards c
  WHERE c.start_ts <= t.ts AND c.end_ts > t.ts AND lower(c.category) = ANY($2::text[])
  LIMIT 1
) f ON t.id IS NOT NULL
GROUP BY win.day
ORDER BY win.day`

const SWITCHES_SQL = `
WITH ${WINDOWS},
ordered AS (
  SELECT start_ts, category, title,
    lag(category) OVER w AS prev_category,
    lag(title) OVER w AS prev_title,
    lag(start_ts) OVER w AS prev_start
  FROM cards
  WHERE start_ts >= (SELECT min(ws) FROM win) - interval '1 day'
    AND start_ts < (SELECT max(we) FROM win)
  WINDOW w AS (ORDER BY start_ts, id)
)
SELECT win.day,
  (count(o.start_ts) FILTER (
    WHERE o.prev_start IS NOT NULL
      AND (lower(o.category) <> lower(o.prev_category) OR o.title <> o.prev_title)
  ))::int AS switches
FROM win
LEFT JOIN ordered o ON o.start_ts >= win.ws AND o.start_ts < win.we
GROUP BY win.day
ORDER BY win.day`

const APPS_SQL = `
WITH ${WINDOWS}
SELECT t.fg_app AS app, count(*)::int AS active_ticks
FROM ticks t
WHERE t.state = 'active' AND t.fg_app IS NOT NULL
  AND t.ts >= (SELECT min(ws) FROM win) AND t.ts < (SELECT max(we) FROM win)
GROUP BY t.fg_app
ORDER BY active_ticks DESC, app
LIMIT ${TOP_APPS}`

async function rangeOffset(q: Query, from: string, to: string): Promise<number> {
  const first = dayBounds(from, DEFAULT_OFFSET_MIN).from
  const last = dayBounds(to, DEFAULT_OFFSET_MIN).to
  const rows = await q(
    'SELECT tz_offset_min FROM ticks WHERE ts >= $1 AND ts < $2 ORDER BY ts DESC LIMIT 1',
    [first, last],
  )
  return rows[0] ? Number(rows[0].tz_offset_min) : DEFAULT_OFFSET_MIN
}

export async function loadMetrics(q: Query, from: string, to: string): Promise<Metrics> {
  const days = dayRange(from, to)
  const offset = await rangeOffset(q, from, to)
  const windows = JSON.stringify(
    days.map((day) => {
      const b = dayBounds(day, offset)
      return { day, ws: b.from, we: b.to }
    }),
  )
  const focus = FOCUS_CATEGORIES.map((c) => c.toLowerCase())
  const [minutes, switches, apps] = await Promise.all([
    q(MINUTES_SQL, [windows, focus]),
    q(SWITCHES_SQL, [windows]),
    q(APPS_SQL, [windows]),
  ])
  const switchesByDay = new Map(switches.map((r) => [String(r.day), Number(r.switches)]))
  const perDay = minutes.map((r) => ({
    day: String(r.day),
    active_min: Number(r.active_ticks) * TICK_MIN,
    focus_min: Number(r.focus_ticks) * TICK_MIN,
    switches: switchesByDay.get(String(r.day)) ?? 0,
  }))
  const sum = (pick: (d: DayMetrics) => number) => perDay.reduce((n, d) => n + pick(d), 0)
  return {
    from,
    to,
    days: perDay,
    apps: apps.map((r) => ({ app: String(r.app), active_min: Number(r.active_ticks) * TICK_MIN })),
    totals: {
      active_min: sum((d) => d.active_min),
      focus_min: sum((d) => d.focus_min),
      switches: sum((d) => d.switches),
    },
  }
}
