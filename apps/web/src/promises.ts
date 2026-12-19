import type { Query } from '@smt/db'
import { iso } from './clock.ts'

export type OpenPromise = {
  id: string
  text: string
  direction: 'i_owe' | 'owed_to_me'
  counterparty: string | null
  due_text: string | null
  quote: string
  created: string
  latest: { kind: string; by: string; ts: string } | null
}

export type OwnerKind = 'done' | 'dropped'

const OPEN_SQL = `
SELECT c.id, c.text, c.direction, c.counterparty, c.due_text, c.quote, c.created_ts,
  e.kind AS latest_kind, e.by AS latest_by, e.ts AS latest_ts
FROM commitments c
LEFT JOIN LATERAL (
  SELECT kind, by, ts FROM commitment_events
  WHERE commitment_id = c.id ORDER BY ts DESC LIMIT 1
) e ON true
WHERE c.status = 'open'
  AND NOT EXISTS (
    SELECT 1 FROM commitment_events o
    WHERE o.commitment_id = c.id AND o.by = 'owner' AND o.kind IN ('done', 'dropped')
  )
ORDER BY c.due_ts NULLS LAST, c.created_ts`

export async function listOpen(q: Query): Promise<OpenPromise[]> {
  const rows = await q(OPEN_SQL)
  return rows.map((r) => ({
    id: String(r.id),
    text: String(r.text),
    direction: r.direction as OpenPromise['direction'],
    counterparty: r.counterparty === null ? null : String(r.counterparty),
    due_text: r.due_text === null ? null : String(r.due_text),
    quote: String(r.quote),
    created: iso(r.created_ts),
    latest:
      r.latest_kind === null
        ? null
        : { kind: String(r.latest_kind), by: String(r.latest_by), ts: iso(r.latest_ts) },
  }))
}

export async function closePromise(
  q: Query,
  id: string,
  kind: OwnerKind,
  eventId: string,
  now: Date,
): Promise<boolean> {
  const rows = await q(
    `INSERT INTO commitment_events (id, commitment_id, ts, kind, by)
     SELECT $1, c.id, $3, $4, 'owner' FROM commitments c WHERE c.id = $2
     RETURNING id`,
    [eventId, id, now.toISOString(), kind],
  )
  return rows.length === 1
}
