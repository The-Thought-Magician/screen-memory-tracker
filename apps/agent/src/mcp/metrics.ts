import { logicalDay } from '@smt/db/time'
import type { Range } from './browse.ts'
import type { Ctx } from './context.ts'
import { IST_MIN } from './timespec.ts'

export const TICK_MIN = 2
const GAP_MIN = 5
const GAP_ROWS = 100

export type Group = 'total' | 'day' | 'week' | 'app' | 'category' | 'project'

const LOCAL_DAY = `(ts AT TIME ZONE 'UTC' + make_interval(mins => tz_offset_min) - interval '4 hours')`
const KEYS: Record<'total' | 'day' | 'week' | 'app', string> = {
  total: `'total'`,
  day: `to_char(${LOCAL_DAY}, 'YYYY-MM-DD')`,
  week: `to_char(date_trunc('week', ${LOCAL_DAY}), 'YYYY-MM-DD')`,
  app: `coalesce(fg_app, '(none)')`,
}

function fromTicks(group: keyof typeof KEYS): string {
  return `SELECT ${KEYS[group]} AS key,
    count(*) FILTER (WHERE state = 'active') * ${TICK_MIN} AS active_min,
    count(*) FILTER (WHERE state = 'active' AND fg_app IS NOT NULL) * ${TICK_MIN} AS focus_min,
    count(*) FILTER (WHERE state = 'idle') * ${TICK_MIN} AS idle_min,
    count(*) FILTER (WHERE state = 'locked') * ${TICK_MIN} AS locked_min,
    count(*) FILTER (WHERE state = 'paused') * ${TICK_MIN} AS paused_min,
    count(*)::int AS ticks
  FROM ticks WHERE ts >= $1 AND ts < $2 AND ts <= $3 ${group === 'app' ? `AND state = 'active'` : ''}
  GROUP BY 1 ORDER BY ${group === 'app' ? 'active_min DESC' : '1'} LIMIT 100`
}

function fromCards(column: string): string {
  return `SELECT ${column} AS key,
    round(sum(extract(epoch FROM least(end_ts, $2::timestamptz) - greatest(start_ts, $1::timestamptz))) / 60)::float8 AS minutes,
    count(*)::int AS cards
  FROM cards WHERE start_ts < $2 AND end_ts > $1 AND end_ts <= $3 GROUP BY 1 ORDER BY minutes DESC LIMIT 100`
}

export async function metrics(ctx: Ctx, r: Range, group: Group) {
  const now = ctx.now().toISOString()
  const args = [r.from, r.to, now]
  if (group === 'category') return { group, rows: await ctx.q(fromCards('category'), args) }
  if (group === 'project') {
    return { group, rows: await ctx.q(fromCards(`coalesce(project_guess, '(none)')`), args) }
  }
  const rows = await ctx.q(fromTicks(group), args)
  if (group !== 'day' && group !== 'week') return { group, rows }
  const today = logicalDay(now, IST_MIN)
  const first = logicalDay(r.from, IST_MIN)
  const last = logicalDay(new Date(Date.parse(r.to) - 1).toISOString(), IST_MIN)
  const stored =
    group === 'day'
      ? await ctx.q(
          'SELECT id, metrics FROM days WHERE id >= $1 AND id <= $2 AND id < $3 ORDER BY id',
          [first, last, today],
        )
      : await ctx.q(
          `SELECT id, start_day, metrics, deltas FROM weeks
           WHERE start_day <= $2 AND start_day::date + 6 >= $1::date AND start_day::date + 7 <= $3::date
           ORDER BY start_day`,
          [first, last, today],
        )
  return { group, rows, stored }
}

export async function coverage(ctx: Ctx, r: Range) {
  const args = [r.from, r.to, ctx.now().toISOString()]
  const [rows, gaps, span] = await Promise.all([
    ctx.q(
      `SELECT id, kind, from_ts, CASE WHEN to_ts > $3 THEN NULL ELSE to_ts END AS to_ts FROM coverage
       WHERE from_ts < $2 AND from_ts <= $3 AND (to_ts IS NULL OR to_ts > $1) ORDER BY from_ts LIMIT 200`,
      args,
    ),
    ctx.q(
      `SELECT prev AS gap_from, ts AS gap_to,
         round(extract(epoch FROM ts - prev) / 60)::int AS gap_min
       FROM (SELECT ts, lag(ts) OVER (ORDER BY ts) AS prev FROM ticks WHERE ts >= $1 AND ts < $2 AND ts <= $3) t
       WHERE ts - prev > interval '${GAP_MIN} minutes' ORDER BY prev LIMIT ${GAP_ROWS}`,
      args,
    ),
    ctx.q(
      `SELECT count(*)::int AS ticks, min(ts) AS first_tick, max(ts) AS last_tick
       FROM ticks WHERE ts >= $1 AND ts < $2 AND ts <= $3`,
      args,
    ),
  ])
  return { coverage: rows, tick_gaps: gaps, ticks: span[0] }
}
