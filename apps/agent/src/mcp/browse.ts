import type { Row } from '@smt/db'
import { logicalDay } from '@smt/db/time'
import type { Ctx } from './context.ts'
import { IST_MIN } from './timespec.ts'

const TIMELINE_ROWS = 200
const DERIVED = ["'tsv'", "'tsv_simple'"]

export type TimelineLevel = 'episode' | 'card' | 'day'
export type Range = { from: string; to: string }

const EPISODES = `SELECT id, start_ts, end_ts, kind, title, left(summary, 300) AS summary,
  round(active_min::numeric, 1)::float8 AS active_min FROM episodes
  WHERE start_ts < $2 AND end_ts > $1 AND end_ts <= $3 ORDER BY start_ts LIMIT ${TIMELINE_ROWS}`
const CARDS = `SELECT id, start_ts, end_ts, category, title, left(summary, 300) AS summary FROM cards
  WHERE start_ts < $2 AND end_ts > $1 AND end_ts <= $3 ORDER BY start_ts LIMIT ${TIMELINE_ROWS}`

export async function timeline(
  ctx: Ctx,
  r: Range,
  level: TimelineLevel,
): Promise<{ level: TimelineLevel; note?: string; rows: Row[] }> {
  const now = ctx.now().toISOString()
  if (level === 'day') {
    const first = logicalDay(r.from, IST_MIN)
    const last = logicalDay(new Date(Date.parse(r.to) - 1).toISOString(), IST_MIN)
    const rows = await ctx.q(
      'SELECT id, digest, metrics, open_loops FROM days WHERE id >= $1 AND id <= $2 AND id < $3 ORDER BY id',
      [first, last, logicalDay(now, IST_MIN)],
    )
    return { level, rows }
  }
  if (level === 'episode') {
    const rows = await ctx.q(EPISODES, [r.from, r.to, now])
    if (rows.length > 0) return { level, rows }
    const fallback = await ctx.q(CARDS, [r.from, r.to, now])
    return { level: 'card', note: 'no episodes in this range, showing cards', rows: fallback }
  }
  return { level, rows: await ctx.q(CARDS, [r.from, r.to, now]) }
}

export type Direction = 'before' | 'after' | 'both'

async function around(
  ctx: Ctx,
  table: 'episodes' | 'cards',
  id: string,
  direction: Direction,
  n: number,
) {
  const now = ctx.now().toISOString()
  const anchor = (
    await ctx.q(`SELECT id, start_ts, end_ts, title FROM ${table} WHERE id = $1 AND end_ts <= $2`, [
      id,
      now,
    ])
  )[0]
  if (!anchor) return null
  const pick = (cmp: '<' | '>', order: 'DESC' | 'ASC') =>
    ctx.q(
      `SELECT id, start_ts, end_ts, title, left(summary, 200) AS summary FROM ${table}
       WHERE start_ts ${cmp} $1 AND id <> $2 AND end_ts <= $4
       ORDER BY start_ts ${order} LIMIT $3`,
      [anchor.start_ts, id, n, now],
    )
  const before = direction === 'after' ? [] : (await pick('<', 'DESC')).reverse()
  const after = direction === 'before' ? [] : await pick('>', 'ASC')
  return { kind: table === 'episodes' ? 'episode' : 'card', anchor, before, after }
}

export async function neighbors(ctx: Ctx, id: string, direction: Direction, n: number) {
  const hit =
    (await around(ctx, 'episodes', id, direction, n)) ??
    (await around(ctx, 'cards', id, direction, n))
  return hit ?? { found: false }
}

const GETS = [
  ['capture', 'captures', 'frame_id', 'ts'],
  ['card', 'cards', 'id', 'end_ts'],
  ['episode', 'episodes', 'id', 'end_ts'],
] as const

export async function get(ctx: Ctx, id: string) {
  for (const [kind, table, key, when] of GETS) {
    const rows = await ctx.q(
      `SELECT to_jsonb(t) - ARRAY[${DERIVED.join(', ')}] AS row FROM ${table} t
       WHERE ${key} = $1 AND ${when} <= $2`,
      [id, ctx.now().toISOString()],
    )
    if (rows[0]) return { found: true, kind, row: rows[0].row }
  }
  return { found: false }
}
