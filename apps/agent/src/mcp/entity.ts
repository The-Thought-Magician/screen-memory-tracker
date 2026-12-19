import type { Range } from './browse.ts'
import type { Ctx } from './context.ts'

const NEAR = 0.4
const MATCHES = 3
const MENTION_ROWS = 50

const FIND = `
WITH hits AS (
  SELECT id AS entity_id, word_similarity($1, name) AS s FROM entities
    WHERE (word_similarity($1, name) > ${NEAR} OR name ILIKE '%' || $1 || '%') AND first_seen <= $2
  UNION ALL
  SELECT entity_id, word_similarity($1, alias) FROM entity_aliases
    WHERE (word_similarity($1, alias) > ${NEAR} OR alias ILIKE '%' || $1 || '%') AND valid_from <= $2
)
SELECT e.id, e.type, e.name, e.first_seen, max(h.s) AS score,
  (SELECT max(ts) FROM mentions m WHERE m.entity_id = e.id AND m.ts <= $2) AS last_seen
FROM entities e JOIN hits h ON h.entity_id = e.id
GROUP BY e.id ORDER BY max(h.s) DESC LIMIT ${MATCHES}`

export async function entity(ctx: Ctx, name: string, r: Range) {
  const now = ctx.now().toISOString()
  const found = await ctx.q(FIND, [name, now])
  const matches = await Promise.all(
    found.map(async (e) => {
      const [aliases, count, mentions] = await Promise.all([
        ctx.q(
          'SELECT alias, source FROM entity_aliases WHERE entity_id = $1 AND valid_from <= $2 ORDER BY alias',
          [e.id, now],
        ),
        ctx.q(
          `SELECT count(*)::int AS n, min(ts) AS first_mention, max(ts) AS last_mention
           FROM mentions WHERE entity_id = $1 AND ts >= $2 AND ts < $3 AND ts <= $4`,
          [e.id, r.from, r.to, now],
        ),
        ctx.q(
          `SELECT id, capture_id, episode_id, role, ts FROM mentions
           WHERE entity_id = $1 AND ts >= $2 AND ts < $3 AND ts <= $4 ORDER BY ts LIMIT ${MENTION_ROWS}`,
          [e.id, r.from, r.to, now],
        ),
      ])
      return { entity: e, aliases, in_range: count[0], mentions }
    }),
  )
  return matches.length === 0
    ? { matches, note: 'no entity matched; try search with the name instead' }
    : { matches }
}
