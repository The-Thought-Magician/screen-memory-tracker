import type { Row } from '@smt/db'
import type { Ctx } from './context.ts'

const K = 60
const POOL = 50
const NEAR = 0.4
const CAPTURES_PER_EPISODE = 3
const EPISODES_DRILLED = 3

type List = { sql: string; any?: true }

export type Level = 'episode' | 'capture' | 'card'
export type Search = { q: string; from: string; to: string; level: Level; limit: number }

export function fuse(lists: string[][]): { id: string; score: number }[] {
  const score = new Map<string, number>()
  for (const list of lists) {
    list.forEach((id, i) => {
      score.set(id, (score.get(id) ?? 0) + 1 / (K + i + 1))
    })
  }
  return [...score].map(([id, s]) => ({ id, score: s })).sort((a, b) => b.score - a.score)
}

const now = (ctx: Ctx) => ctx.now().toISOString()

async function ids(ctx: Ctx, sql: string, params: unknown[]): Promise<string[]> {
  return (await ctx.q(sql, params)).map((r) => String(r.id))
}

async function inOrder(
  ctx: Ctx,
  sql: string,
  found: { id: string; score: number }[],
): Promise<Row[]> {
  if (found.length === 0) return []
  const rows = await ctx.q(sql, [found.map((f) => f.id)])
  const byId = new Map(rows.map((r) => [String(r.id), r]))
  return found.flatMap((f) => {
    const row = byId.get(f.id)
    return row ? [{ ...row, score: Number(f.score.toFixed(5)) }] : []
  })
}

const WORD = /[^a-z0-9_]+/

export function anyWord(q: string): string {
  const words = q
    .toLowerCase()
    .split(WORD)
    .filter((w) => w.length >= 3)
  return [...new Set(words)].join(' or ')
}

function spanLists(table: 'episodes' | 'cards'): List[] {
  const within = 'start_ts < $3 AND end_ts > $2 AND end_ts <= $4'
  const fts = `SELECT id FROM ${table}, websearch_to_tsquery('english', $1) AS tq
     WHERE tsv @@ tq AND ${within} ORDER BY ts_rank_cd(tsv, tq) DESC LIMIT ${POOL}`
  return [
    { sql: fts },
    { sql: fts, any: true },
    {
      sql: `SELECT id FROM ${table}
     WHERE ${within} AND word_similarity($1, title) > ${NEAR}
     ORDER BY word_similarity($1, title) DESC LIMIT ${POOL}`,
    },
  ]
}

const NAMES = `smt_join(documents) || ' ' || smt_join(urls) || ' ' || smt_join(people)`
const WHEN = `ts >= $2 AND ts < $3 AND ts <= $4 AND capture_quality <> 'junk'`
const ENGLISH = `SELECT frame_id AS id FROM captures, websearch_to_tsquery('english', $1) AS tq
   WHERE tsv @@ tq AND ${WHEN} ORDER BY ts_rank_cd(tsv, tq) DESC LIMIT ${POOL}`
const CAPTURE_LISTS: List[] = [
  { sql: ENGLISH },
  { sql: ENGLISH, any: true },
  {
    sql: `SELECT frame_id AS id FROM captures, websearch_to_tsquery('simple', $1) AS tq
   WHERE tsv_simple @@ tq AND ${WHEN} ORDER BY ts_rank_cd(tsv_simple, tq) DESC LIMIT ${POOL}`,
  },
  {
    sql: `SELECT frame_id AS id FROM captures
   WHERE ${WHEN} AND word_similarity($1, ${NAMES}) > ${NEAR}
   ORDER BY word_similarity($1, ${NAMES}) DESC LIMIT ${POOL}`,
  },
]

async function fused(ctx: Ctx, lists: List[], s: Search) {
  const results = await Promise.all(
    lists.map((l) => ids(ctx, l.sql, [l.any ? anyWord(s.q) : s.q, s.from, s.to, now(ctx)])),
  )
  return fuse(results).slice(0, s.limit)
}

async function countIn(ctx: Ctx, table: 'episodes' | 'cards', s: Search): Promise<number> {
  const rows = await ctx.q(
    `SELECT count(*)::int AS n FROM ${table} WHERE start_ts < $2 AND end_ts > $1 AND end_ts <= $3`,
    [s.from, s.to, now(ctx)],
  )
  return Number(rows[0]?.n ?? 0)
}

async function cards(ctx: Ctx, s: Search): Promise<Row[]> {
  return inOrder(
    ctx,
    `SELECT id, start_ts, end_ts, category, title, left(summary, 300) AS summary
     FROM cards WHERE id = ANY($1::text[])`,
    await fused(ctx, spanLists('cards'), s),
  )
}

async function captures(ctx: Ctx, s: Search): Promise<Row[]> {
  const found = await fused(ctx, CAPTURE_LISTS, s)
  if (found.length === 0) return []
  const rows = await ctx.q(
    `SELECT frame_id AS id, ts, activity, apps, urls, documents, left(retrieval_text, 300) AS retrieval_text,
       ts_headline('simple', visible_text, websearch_to_tsquery('simple', $2),
         'MaxFragments=1, MaxWords=30, MinWords=10') AS snippet
     FROM captures WHERE frame_id = ANY($1::text[])`,
    [found.map((f) => f.id), s.q],
  )
  const byId = new Map(rows.map((r) => [String(r.id), r]))
  return found.flatMap((f) => {
    const row = byId.get(f.id)
    return row ? [{ ...row, score: Number(f.score.toFixed(5)) }] : []
  })
}

async function episodes(ctx: Ctx, s: Search): Promise<Row[]> {
  const top = await inOrder(
    ctx,
    `SELECT id, start_ts, end_ts, kind, title, left(summary, 300) AS summary, capture_ids
     FROM episodes WHERE id = ANY($1::text[])`,
    await fused(ctx, spanLists('episodes'), s),
  )
  return Promise.all(
    top.map(async ({ capture_ids, ...episode }, i) => {
      if (i >= EPISODES_DRILLED) return episode
      const inside = await ctx.q(
        `SELECT frame_id AS id, ts, activity, left(retrieval_text, 200) AS retrieval_text
         FROM captures, websearch_to_tsquery('english', $2) AS tq
         WHERE frame_id = ANY($1::text[]) AND tsv @@ tq
         ORDER BY ts_rank_cd(tsv, tq) DESC LIMIT ${CAPTURES_PER_EPISODE}`,
        [capture_ids, s.q],
      )
      return { ...episode, captures: inside }
    }),
  )
}

export async function search(
  ctx: Ctx,
  s: Search,
): Promise<{ level: Level; note?: string; results: Row[] }> {
  if (s.level === 'capture') return { level: 'capture', results: await captures(ctx, s) }
  if (s.level === 'card') return { level: 'card', results: await cards(ctx, s) }
  if ((await countIn(ctx, 'episodes', s)) === 0) {
    return {
      level: 'card',
      note: 'no episodes in this range, searched cards instead',
      results: await cards(ctx, s),
    }
  }
  return { level: 'episode', results: await episodes(ctx, s) }
}
