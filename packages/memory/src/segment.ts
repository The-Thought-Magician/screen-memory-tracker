import type { Card, Episode, Tick } from '@smt/db'
import { dayBounds, logicalDay } from '@smt/db'
import type { Seen } from './read.ts'
import {
  CLOSE_AFTER_TICKS,
  KIND_OF,
  type Kind,
  MIN_MS,
  MODEL,
  PROMPT_VERSION,
  SUMMARY_CAP,
  TICK_JITTER,
  TICK_MIN,
  TITLE_SIMILARITY,
} from './rules.ts'
import { span } from './when.ts'

type Ann = {
  tick: Tick
  card: Card | null
  category: string | null
  project: string | null
  day: string
}

type Run = {
  anns: Ann[]
  last: Ann
  quiet: number
  interruptions: number
  day: string
  dayEnd: number
}

export type SegmentInput = {
  ticks: readonly Tick[]
  cards: readonly Card[]
  captures: readonly Seen[]
  projectOf: ReadonlyMap<string, string | null>
  builtAt: string
}

const family = (app: string | null) =>
  (app ?? '')
    .toLowerCase()
    .replace(/\.exe$/, '')
    .replace(/[^a-z0-9]/g, '')
const words = (title: string | null) =>
  new Set((title ?? '').toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])

function similar(a: Tick, b: Tick): boolean {
  const fa = family(a.fg_app)
  if (fa !== '' && fa === family(b.fg_app)) return true
  const wa = words(a.fg_title)
  const wb = words(b.fg_title)
  const shared = [...wa].filter((w) => wb.has(w)).length
  const union = wa.size + wb.size - shared
  return union > 0 && shared / union >= TITLE_SIMILARITY
}

const joins = (run: Run, a: Ann): boolean =>
  (a.card !== null && a.card.id === run.last.card?.id) ||
  (a.category === run.last.category &&
    a.project === run.last.project &&
    similar(run.last.tick, a.tick))

function missingTicks(a: Tick, b: Tick): number {
  const gap = (Date.parse(b.ts) - Date.parse(a.ts)) / MIN_MS
  return Math.max(0, Math.ceil(gap / TICK_MIN - TICK_JITTER))
}

const mostCommon = <T>(items: readonly T[]): T | undefined => {
  const counts = new Map<T, number>()
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1)
  let best: T | undefined
  let n = 0
  for (const [item, c] of counts) {
    if (c > n) {
      best = item
      n = c
    }
  }
  return best
}

function build(run: Run, input: SegmentInput): Episode {
  const first = run.anns[0] as Ann
  const lastTick = run.anns.at(-1) as Ann
  const start = first.tick.ts
  const endMs = Math.min(Date.parse(lastTick.tick.ts) + TICK_MIN * MIN_MS, run.dayEnd)
  const end = new Date(endMs).toISOString()
  const wall = (endMs - Date.parse(start)) / MIN_MS
  const offset = first.tick.tz_offset_min
  const category = mostCommon(run.anns.map((a) => a.category)) ?? null
  const cards = [
    ...new Map(run.anns.flatMap((a) => (a.card ? [[a.card.id, a.card] as const] : []))).values(),
  ]
  const main = mostCommon(run.anns.flatMap((a) => (a.card ? [a.card.id] : [])))
  const lead = cards.find((c) => c.id === main)
  const apps = [
    ...new Set([
      ...cards.flatMap((c) => c.apps),
      ...run.anns.flatMap((a) => (a.tick.fg_app ? [a.tick.fg_app.replace(/\.exe$/i, '')] : [])),
    ]),
  ].slice(0, 8)
  const title =
    lead?.title ||
    [first.tick.fg_app?.replace(/\.exe$/i, ''), first.tick.fg_title]
      .filter(Boolean)
      .join(': ')
      .slice(0, 120) ||
    'Unanalysed activity'
  const summary = [...new Set(cards.map((c) => c.summary.trim()).filter(Boolean))]
    .join(' ')
    .slice(0, SUMMARY_CAP)
  const kind: Kind = (category && KIND_OF[category]) || 'other'
  const captureIds = input.captures
    .filter((c) => c.ts >= start && c.ts < end)
    .map((c) => c.frame_id)
  const retrieval = [
    `${span(start, end, offset)}: ${category ?? 'Unanalysed'}, ${title}.`,
    summary,
    apps.length ? `Apps: ${apps.join(', ')}.` : '',
  ]
    .filter(Boolean)
    .join(' ')
  return {
    id: `ep-${first.tick.id}`,
    start_ts: start,
    end_ts: end,
    active_min: Math.min(run.anns.length * TICK_MIN, wall),
    wall_min: wall,
    key: `${category ?? 'none'}|${first.project ?? 'none'}|${family(first.tick.fg_app)}`,
    kind,
    capture_ids: captureIds,
    interruptions: run.interruptions,
    project_id: first.project,
    title,
    summary,
    retrieval_text: retrieval,
    source_ids: cards.map((c) => c.id),
    prompt_version: PROMPT_VERSION,
    model: MODEL,
    built_at: input.builtAt,
  }
}

export function segment(input: SegmentInput): Episode[] {
  const cards = [...input.cards].sort((a, b) => a.start_ts.localeCompare(b.start_ts))
  const anns: Ann[] = [...input.ticks]
    .sort((a, b) => a.ts.localeCompare(b.ts) || a.id.localeCompare(b.id))
    .map((tick) => {
      const card = cards.find((c) => c.start_ts <= tick.ts && tick.ts < c.end_ts) ?? null
      return {
        tick,
        card,
        category: card?.category ?? null,
        project: card ? (input.projectOf.get(card.id) ?? null) : null,
        day: logicalDay(tick.ts, tick.tz_offset_min),
      }
    })

  const episodes: Episode[] = []
  let run: Run | null = null
  const close = () => {
    if (run) episodes.push(build(run, input))
    run = null
  }
  const open = (a: Ann): Run => ({
    anns: [a],
    last: a,
    quiet: 0,
    interruptions: 0,
    day: a.day,
    dayEnd: Date.parse(dayBounds(a.day, a.tick.tz_offset_min).to),
  })

  anns.forEach((a, i) => {
    const prev = anns[i - 1]
    if (run && prev) run.quiet += missingTicks(prev.tick, a.tick)
    if (run && a.day !== run.day) close()
    if (a.tick.state !== 'active') {
      if (run) {
        run.quiet += 1
        if (run.quiet >= CLOSE_AFTER_TICKS) close()
      }
      return
    }
    if (run && run.quiet >= CLOSE_AFTER_TICKS) close()
    if (!run) {
      run = open(a)
      return
    }
    run.quiet = 0
    if (joins(run, a)) {
      run.anns.push(a)
      run.last = a
      return
    }
    const next = anns[i + 1]
    const detour =
      next !== undefined &&
      next.tick.state === 'active' &&
      next.day === run.day &&
      missingTicks(a.tick, next.tick) === 0 &&
      joins(run, next)
    if (detour) {
      run.anns.push(a)
      run.interruptions += 1
      return
    }
    close()
    run = open(a)
  })
  close()
  return episodes
}
