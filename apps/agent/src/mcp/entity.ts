import type { Range } from './browse.ts'
import type { Ctx } from './context.ts'

const NEAR = 0.4
const MATCHES = 3
const MENTION_ROWS = 50

const FIND = `
WITH hits AS (
  SELECT id AS entity_id, word_similarity($1, name) AS s FROM entities
    WHERE word_similarity($1, name) > ${NEAR} OR name ILIKE '%' || $1 || '%'
  UNION ALL
  SELECT entity_id, word_similarity($1, alias) FROM entity_aliases
    WHERE word_similarity($1, alias) > ${NEAR} OR alias ILIKE '%' || $1 || '%'
)
SELECT e.id, e.type, e.name, e.first_seen, e.last_seen, max(h.s) AS score
FROM entities e JOIN hits h ON h.entity_id = e.id
GROUP BY e.id ORDER BY max(h.s) DESC LIMIT ${MATCHES}`

export async function entity(ctx: Ctx, name: string, r: Range) {
  const found = await ctx.q(FIND, [name])
  const matches = await Promise.all(
    found.map(async (e) => {
      const [aliases, count, mentions] = await Promise.all([
        ctx.q('SELECT alias, source FROM entity_aliases WHERE entity_id = $1 ORDER BY alias', [
          e.id,
        ]),
        ctx.q(
          `SELECT count(*)::int AS n, min(ts) AS first_mention, max(ts) AS last_mention
           FROM mentions WHERE entity_id = $1 AND ts >= $2 AND ts < $3`,
          [e.id, r.from, r.to],
        ),
        ctx.q(
          `SELECT id, capture_id, episode_id, role, ts FROM mentions
           WHERE entity_id = $1 AND ts >= $2 AND ts < $3 ORDER BY ts LIMIT ${MENTION_ROWS}`,
          [e.id, r.from, r.to],
        ),
      ])
      return { entity: e, aliases, in_range: count[0], mentions }
    }),
  )
  return matches.length === 0
    ? { matches, note: 'no entity matched; try search with the name instead' }
    : { matches }
}
