import type { Episode, Query } from '@smt/db'
import { dayBounds, logicalDay, upsertRows } from '@smt/db'
import { extractCommitments } from './commitments.ts'
import { extractEntities } from './entities.ts'
import { buildDays, weekRow } from './metrics.ts'
import { assignProjects } from './projects.ts'
import { guessCounts, latestOffset, load } from './read.ts'
import { DEFAULT_OFFSET_MIN, MARGIN_MS, MODEL, RECENT_DAYS } from './rules.ts'
import { segment } from './segment.ts'
import { addDays, mondayOf } from './when.ts'
import { insertRows, KEEP_EXISTING } from './write.ts'

export type Rebuilt = {
  episodes: number
  entities: number
  mentions: number
  commitments: number
  days: number
  weeks: number
  projects: number
}

const ENTITY_CONFLICT = `(id) DO UPDATE SET
  first_seen = LEAST(entities.first_seen, EXCLUDED.first_seen),
  last_seen = GREATEST(entities.last_seen, EXCLUDED.last_seen),
  source_ids = EXCLUDED.source_ids, built_at = EXCLUDED.built_at`

const DAY_CONFLICT = `(id) DO UPDATE SET
  metrics = EXCLUDED.metrics, built_at = EXCLUDED.built_at,
  source_ids = CASE WHEN days.digest IS NULL THEN EXCLUDED.source_ids ELSE days.source_ids END`

const WEEK_CONFLICT = `(id) DO UPDATE SET
  start_day = EXCLUDED.start_day, metrics = EXCLUDED.metrics, built_at = EXCLUDED.built_at,
  source_ids = CASE WHEN weeks.digest IS NULL THEN EXCLUDED.source_ids ELSE weeks.source_ids END`

function daysBetween(from: string, to: string): string[] {
  const days: string[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) days.push(d)
  return days
}

async function keepModelWork(q: Query, episodes: Episode[], lo: string, hi: string): Promise<void> {
  const rows = await q(
    `SELECT id, title, summary, prompt_version, model, project_id FROM episodes
     WHERE start_ts >= $1 AND start_ts < $2`,
    [lo, hi],
  )
  const kept = new Map(rows.map((r) => [String(r.id), r]))
  for (const e of episodes) {
    const old = kept.get(e.id)
    if (!old) continue
    if (old.model !== MODEL) {
      e.title = String(old.title)
      e.summary = String(old.summary)
      e.prompt_version = String(old.prompt_version)
      e.model = String(old.model)
    }
    if (e.project_id === null && old.project_id !== null) e.project_id = String(old.project_id)
  }
}

// Rebuilds every code-made level for the logical days that overlap [from, to).
// The range is widened to whole logical days so no episode is cut at an arbitrary edge;
// one hour either side is read for context only and never written.
export async function rebuild(
  q: Query,
  from: string,
  to: string,
  now: Date = new Date(),
): Promise<Rebuilt> {
  if (!(Date.parse(from) < Date.parse(to))) throw new RangeError(`empty range: ${from} to ${to}`)
  const offset = (await latestOffset(q, to)) ?? DEFAULT_OFFSET_MIN
  const firstDay = logicalDay(from, offset)
  const lastDay = logicalDay(new Date(Date.parse(to) - 1).toISOString(), offset)
  const lo = dayBounds(firstDay, offset).from
  const hi = dayBounds(lastDay, offset).to
  const builtAt = now.toISOString()
  const data = await load(
    q,
    new Date(Date.parse(lo) - MARGIN_MS).toISOString(),
    new Date(Date.parse(hi) + MARGIN_MS).toISOString(),
  )
  const inRange = <T extends { ts: string }>(rows: T[]) =>
    rows.filter((r) => r.ts >= lo && r.ts < hi)
  const captures = inRange(data.captures)

  const guesses = [
    ...new Set(
      data.cards.flatMap((c) =>
        c.project_guess?.trim() ? [c.project_guess.trim().toLowerCase()] : [],
      ),
    ),
  ]
  const { projectOf, created } = assignProjects({
    ...data,
    guessCounts: await guessCounts(q, guesses),
    builtAt,
  })
  await insertRows(q, 'projects', created, KEEP_EXISTING)

  const episodes = segment({ ...data, captures: data.captures, projectOf, builtAt }).filter(
    (e) => e.start_ts >= lo && e.start_ts < hi,
  )
  await keepModelWork(q, episodes, lo, hi)
  await upsertRows(q, 'episodes', episodes)
  await q(
    'DELETE FROM episodes WHERE start_ts >= $1 AND start_ts < $2 AND NOT (id = ANY($3::text[]))',
    [lo, hi, episodes.map((e) => e.id)],
  )

  const roots = data.rules.filter((r) => r.kind === 'repo').map((r) => r.pattern)
  const found = extractEntities(captures, data.cards, episodes, data.ticks, roots, builtAt)
  await insertRows(q, 'entities', found.entities, ENTITY_CONFLICT)
  await upsertRows(q, 'entity_aliases', found.aliases)
  await upsertRows(q, 'mentions', found.mentions)

  const promised = extractCommitments(captures, data.ticks, builtAt)
  await insertRows(q, 'commitments', promised.commitments, KEEP_EXISTING)
  await upsertRows(q, 'commitment_events', promised.events)

  const days = buildDays(
    daysBetween(firstDay, lastDay),
    { fallbackOffset: offset, ...data, episodes, now },
    builtAt,
  )
  await insertRows(q, 'days', days, DAY_CONFLICT)
  const mondays = [...new Set(days.map((d) => mondayOf(d.id)))]
  const weeks = []
  for (const monday of mondays) {
    const rows = await q('SELECT id, metrics FROM days WHERE id >= $1 AND id <= $2 ORDER BY id', [
      monday,
      addDays(monday, 6),
    ])
    const week = weekRow(
      rows.map((r) => ({ id: String(r.id), metrics: r.metrics as Record<string, unknown> })),
      builtAt,
    )
    if (week) weeks.push(week)
  }
  await insertRows(q, 'weeks', weeks, WEEK_CONFLICT)

  return {
    episodes: episodes.length,
    entities: found.entities.length,
    mentions: found.mentions.length,
    commitments: promised.commitments.length,
    days: days.length,
    weeks: weeks.length,
    projects: created.length,
  }
}

// Rebuilds the current and previous logical day; cheap enough to run after every flush.
export async function rebuildRecent(q: Query, now: Date): Promise<Rebuilt> {
  const at = now.toISOString()
  const offset = (await latestOffset(q, at)) ?? DEFAULT_OFFSET_MIN
  const first = addDays(logicalDay(at, offset), 1 - RECENT_DAYS)
  return rebuild(q, dayBounds(first, offset).from, at, now)
}
