import type { Row } from '@smt/db'
import type { Range } from './browse.ts'
import type { Ctx } from './context.ts'

const ROWS = 100

export type FactKind =
  'promise' | 'action_item' | 'decision' | 'deadline' | 'preference' | 'account'
export type Facts = {
  kind: FactKind | undefined
  person: string | undefined
  status: string | undefined
  range: Range
  asOf: string
}

const COMMITMENTS = `
SELECT * FROM (
  SELECT c.id, c.text, c.direction, c.counterparty, c.due_text, c.due_ts, c.quote, c.capture_id,
    c.created_ts, e.kind AS latest_event, e.ts AS latest_event_ts,
    e.evidence_capture_id, e."by" AS latest_by,
    CASE WHEN e.kind IS NULL OR e.kind = 'opened' THEN 'open' ELSE e.kind END AS status_as_of
  FROM commitments c
  LEFT JOIN LATERAL (
    SELECT kind, ts, evidence_capture_id, "by" FROM commitment_events
    WHERE commitment_id = c.id AND ts <= $4 ORDER BY ts DESC LIMIT 1
  ) e ON true
  WHERE c.created_ts >= $1 AND c.created_ts < $2 AND c.created_ts <= $4
    AND ($5::text IS NULL OR c.counterparty ILIKE '%' || $5 || '%'
      OR c.text ILIKE '%' || $5 || '%' OR c.quote ILIKE '%' || $5 || '%')
) x WHERE $3::text IS NULL OR status_as_of = $3
ORDER BY created_ts DESC LIMIT ${ROWS}`

const FACTS = `
SELECT id, kind, text, quote, capture_id, valid_from, NULL::timestamptz AS valid_to FROM facts
WHERE valid_from >= $1 AND valid_from < $2 AND valid_from <= $4
  AND (valid_to IS NULL OR valid_to > $4)
  AND ($3::text IS NULL OR kind = $3)
  AND ($5::text IS NULL OR text ILIKE '%' || $5 || '%' OR quote ILIKE '%' || $5 || '%')
ORDER BY valid_from DESC LIMIT ${ROWS}`

const ACTION_ITEMS = `
SELECT frame_id AS id, ts, action_items FROM captures
WHERE ts >= $1 AND ts < $2 AND ts <= $3 AND cardinality(action_items) > 0
  AND ($4::text IS NULL OR smt_join(action_items) ILIKE '%' || $4 || '%')
ORDER BY ts DESC LIMIT ${ROWS}`

export async function facts(ctx: Ctx, f: Facts) {
  const { from, to } = f.range
  const out: { commitments?: Row[]; facts?: Row[]; action_items?: Row[] } = {}
  const person = f.person ?? null
  if (f.kind === undefined || f.kind === 'promise') {
    out.commitments = await ctx.q(COMMITMENTS, [from, to, f.status ?? null, f.asOf, person])
  }
  if (f.kind === undefined || ['decision', 'deadline', 'preference', 'account'].includes(f.kind)) {
    out.facts = await ctx.q(FACTS, [from, to, f.kind ?? null, f.asOf, person])
  }
  if (f.kind === 'action_item') {
    out.action_items = await ctx.q(ACTION_ITEMS, [from, to, f.asOf, person])
  }
  return { as_of: f.asOf, ...out }
}
