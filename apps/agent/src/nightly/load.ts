import type { Query } from '@smt/db'
import { dayBounds, formatLocal } from '@smt/db'
import { IST_OFFSET_MIN } from '../prompts/card.ts'

export const bounds = (day: string) => dayBounds(day, IST_OFFSET_MIN)

export const iso = (value: unknown): string =>
  value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString()

export const local = (ts: string): string => formatLocal(ts, IST_OFFSET_MIN)
export const clock = (ts: string): string => local(ts).split(' ')[2] ?? ''

export type EpisodeRow = {
  id: string
  start_ts: string
  end_ts: string
  active_min: number
  kind: string
  project_id: string | null
  capture_ids: string[]
  title: string
  summary: string
  model: string
}

export type Shot = {
  id: string
  ts: string
  quality: 'good' | 'partial'
  confidence: number
  retrieval: string
  visible: string
}

export type CardRow = {
  start_ts: string
  end_ts: string
  category: string
  title: string
  summary: string
}

const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : [])

export async function dayEpisodes(q: Query, day: string): Promise<EpisodeRow[]> {
  const { from, to } = bounds(day)
  const rows = await q(
    `SELECT id, start_ts, end_ts, active_min, kind, project_id, capture_ids, title, summary, model
     FROM episodes WHERE start_ts >= $1 AND start_ts < $2 ORDER BY start_ts`,
    [from, to],
  )
  return rows.map((r) => ({
    id: String(r.id),
    start_ts: iso(r.start_ts),
    end_ts: iso(r.end_ts),
    active_min: Number(r.active_min),
    kind: String(r.kind),
    project_id: r.project_id === null ? null : String(r.project_id),
    capture_ids: list(r.capture_ids),
    title: String(r.title),
    summary: String(r.summary),
    model: String(r.model),
  }))
}

const SHOT_COLUMNS =
  'frame_id, ts, capture_quality, confidence, retrieval_text, visible_text FROM captures'

function shots(rows: Record<string, unknown>[]): Shot[] {
  return rows
    .filter((r) => r.capture_quality === 'good' || r.capture_quality === 'partial')
    .map((r) => ({
      id: String(r.frame_id),
      ts: iso(r.ts),
      quality: r.capture_quality as Shot['quality'],
      confidence: Number(r.confidence),
      retrieval: String(r.retrieval_text),
      visible: String(r.visible_text),
    }))
    .sort(
      (a, b) =>
        Number(b.quality === 'good') - Number(a.quality === 'good') ||
        b.confidence - a.confidence ||
        a.ts.localeCompare(b.ts),
    )
}

// Usable captures (not junk), most trustworthy first.
export async function shotsByIds(q: Query, ids: readonly string[]): Promise<Shot[]> {
  if (ids.length === 0) return []
  return shots(await q(`SELECT ${SHOT_COLUMNS} WHERE frame_id = ANY($1::text[])`, [ids]))
}

export async function dayShots(q: Query, day: string): Promise<Shot[]> {
  const { from, to } = bounds(day)
  return shots(await q(`SELECT ${SHOT_COLUMNS} WHERE ts >= $1 AND ts < $2`, [from, to]))
}

export async function dayCards(q: Query, day: string): Promise<CardRow[]> {
  const { from, to } = bounds(day)
  const rows = await q(
    `SELECT start_ts, end_ts, category, title, summary FROM cards
     WHERE start_ts < $2 AND end_ts > $1 ORDER BY start_ts`,
    [from, to],
  )
  return rows.map((r) => ({
    start_ts: iso(r.start_ts),
    end_ts: iso(r.end_ts),
    category: String(r.category),
    title: String(r.title),
    summary: String(r.summary),
  }))
}

export async function dayMetrics(q: Query, day: string): Promise<Record<string, unknown> | null> {
  const rows = await q('SELECT metrics FROM days WHERE id = $1', [day])
  const first = rows[0]
  return first ? (first.metrics as Record<string, unknown>) : null
}

export type OpenPromise = {
  id: string
  text: string
  direction: string
  counterparty: string | null
  due_text: string | null
  quote: string
  capture_id: string
  created_ts: string
}

// Open commitments that the owner has not closed; a model `done` proposal still counts as open.
export async function openPromises(q: Query, before: string): Promise<OpenPromise[]> {
  const rows = await q(
    `SELECT c.id, c.text, c.direction, c.counterparty, c.due_text, c.quote, c.capture_id, c.created_ts
     FROM commitments c
     WHERE c.status = 'open' AND c.created_ts < $1
       AND NOT EXISTS (
         SELECT 1 FROM commitment_events o
         WHERE o.commitment_id = c.id AND o.by = 'owner' AND o.kind IN ('done', 'dropped')
       )
     ORDER BY c.created_ts DESC`,
    [before],
  )
  return rows.map((r) => ({
    id: String(r.id),
    text: String(r.text),
    direction: String(r.direction),
    counterparty: r.counterparty === null ? null : String(r.counterparty),
    due_text: r.due_text === null ? null : String(r.due_text),
    quote: String(r.quote),
    capture_id: String(r.capture_id),
    created_ts: iso(r.created_ts),
  }))
}
