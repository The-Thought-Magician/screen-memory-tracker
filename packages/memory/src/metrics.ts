import type { Card, Coverage, Day, Episode, Tick, TickState, Week } from '@smt/db'
import { dayBounds, logicalDay } from '@smt/db'
import {
  FOCUS_CATEGORIES,
  FOCUS_GAP_MIN,
  MIN_MS,
  MODEL,
  PROMPT_VERSION,
  TICK_MIN,
  TOP_APPS,
} from './rules.ts'
import { isoWeekId, mondayOf } from './when.ts'

type Iv = [number, number]
type Minutes = Record<string, number>

const clip = (ivs: readonly Iv[], lo: number, hi: number): Iv[] =>
  ivs.map(([a, b]): Iv => [Math.max(a, lo), Math.min(b, hi)]).filter(([a, b]) => b > a)

function union(ivs: readonly Iv[], gap = 0): Iv[] {
  const out: Iv[] = []
  for (const [a, b] of [...ivs].sort((x, y) => x[0] - y[0])) {
    const tail = out.at(-1)
    if (tail && (a <= tail[1] || a - tail[1] < gap)) tail[1] = Math.max(tail[1], b)
    else out.push([a, b])
  }
  return out
}

function subtract(ivs: readonly Iv[], cut: readonly Iv[]): Iv[] {
  let rest: Iv[] = ivs.map(([a, b]): Iv => [a, b])
  for (const [ca, cb] of cut) {
    rest = rest.flatMap(([a, b]): Iv[] => {
      if (cb <= a || ca >= b) return [[a, b]]
      return [...(ca > a ? [[a, ca] as Iv] : []), ...(cb < b ? [[cb, b] as Iv] : [])]
    })
  }
  return rest
}

const total = (ivs: readonly Iv[]) => ivs.reduce((n, [a, b]) => n + (b - a), 0) / MIN_MS
const round = (n: number) => Math.round(n * 10) / 10
const add = (into: Minutes, key: string, n: number) => {
  into[key] = round((into[key] ?? 0) + n)
}
const appName = (app: string) => app.replace(/\.exe$/i, '')
const span = (c: { start_ts: string; end_ts: string }): Iv => [
  Date.parse(c.start_ts),
  Date.parse(c.end_ts),
]

export type DayInput = {
  day: string
  fallbackOffset: number
  ticks: readonly Tick[]
  cards: readonly Card[]
  episodes: readonly Episode[]
  coverage: readonly Coverage[]
  now: Date
}

const UNKNOWN_KINDS = ['agent_down', 'asleep', 'quota_paused'] as const

export function dayMetrics(input: DayInput): Record<string, unknown> | null {
  const mine = input.ticks.filter((t) => logicalDay(t.ts, t.tz_offset_min) === input.day)
  const offset = mine[0]?.tz_offset_min ?? input.fallbackOffset
  const bounds = dayBounds(input.day, offset)
  const lo = Date.parse(bounds.from)
  const hi = Math.min(Date.parse(bounds.to), input.now.getTime())
  if (hi <= lo) return null

  const ordered = [...input.ticks].sort((a, b) => a.ts.localeCompare(b.ts))
  const cards = [...input.cards].sort((a, b) => a.start_ts.localeCompare(b.start_ts))
  const cardOf = (t: Tick) => cards.find((c) => c.start_ts <= t.ts && t.ts < c.end_ts)
  const slices = ordered.flatMap((t, i): { tick: Tick; iv: Iv }[] => {
    const start = Date.parse(t.ts)
    const next = ordered[i + 1]
    const end = Math.min(start + TICK_MIN * MIN_MS, next ? Date.parse(next.ts) : Infinity)
    return clip([[start, end]], lo, hi).map((iv) => ({ tick: t, iv }))
  })

  const active = slices.filter((s) => s.tick.state === 'active')
  const stateMin = (state: TickState) =>
    round(total(slices.filter((s) => s.tick.state === state).map((s) => s.iv)))
  const categoryMin: Minutes = {}
  const appMin: Minutes = {}
  let focus = 0
  let unanalysed = 0
  for (const s of active) {
    const min = total([s.iv])
    const card = cardOf(s.tick)
    if (card) add(categoryMin, card.category, min)
    else unanalysed += min
    if (card && FOCUS_CATEGORIES.includes(card.category)) focus += min
    add(appMin, s.tick.fg_app ? appName(s.tick.fg_app) : 'unknown', min)
  }

  const dayCards = cards.filter((c) => clip([span(c)], lo, hi).length > 0)
  const meeting = union(clip(dayCards.filter((c) => c.category === 'Meeting').map(span), lo, hi))
  const focusBlocks = union(
    clip(dayCards.filter((c) => FOCUS_CATEGORIES.includes(c.category)).map(span), lo, hi),
    FOCUS_GAP_MIN * MIN_MS,
  )
  const switches = dayCards.filter((c, i) => {
    const prev = dayCards[i - 1]
    return prev !== undefined && (prev.category !== c.category || prev.title !== c.title)
  }).length

  const covered = union(slices.map((s) => s.iv))
  let unknown = subtract([[lo, hi]], covered)
  const unknownBy: Minutes = {}
  for (const kind of UNKNOWN_KINDS) {
    const spans = input.coverage
      .filter((c) => c.kind === kind)
      .map((c): Iv => [Date.parse(c.from_ts), c.to_ts ? Date.parse(c.to_ts) : hi])
    const hit = union(clip(spans, lo, hi))
    const inside = subtract(unknown, subtract(unknown, hit))
    unknownBy[kind] = round(total(inside))
    unknown = subtract(unknown, inside)
  }
  unknownBy.untracked = round(total(unknown))

  const projectMin: Minutes = {}
  for (const e of input.episodes) {
    const start = Date.parse(e.start_ts)
    if (start >= lo && start < hi) add(projectMin, e.project_id ?? 'unassigned', e.active_min)
  }

  return {
    window_min: round((hi - lo) / MIN_MS),
    active_min: round(total(active.map((s) => s.iv))),
    focus_min: round(focus),
    meeting_min: round(total(meeting)),
    idle_min: stateMin('idle'),
    locked_min: stateMin('locked'),
    paused_min: stateMin('paused'),
    unknown_min: round(total(subtract([[lo, hi]], covered))),
    unknown_by: unknownBy,
    unanalysed_min: round(unanalysed),
    context_switches: switches,
    longest_focus_min: round(Math.max(0, ...focusBlocks.map(([a, b]) => (b - a) / MIN_MS))),
    top_apps: Object.entries(appMin)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, TOP_APPS)
      .map(([app, min]) => ({ app, min })),
    category_min: categoryMin,
    project_min: projectMin,
    episodes: input.episodes.filter(
      (e) => Date.parse(e.start_ts) >= lo && Date.parse(e.start_ts) < hi,
    ).length,
  }
}

export function buildDays(
  days: readonly string[],
  data: Omit<DayInput, 'day'>,
  builtAt: string,
): Day[] {
  return days.flatMap((day) => {
    const metrics = dayMetrics({ ...data, day })
    return metrics
      ? [
          {
            id: day,
            metrics,
            digest: null,
            open_loops: [],
            source_ids: [],
            prompt_version: PROMPT_VERSION,
            model: MODEL,
            built_at: builtAt,
          },
        ]
      : []
  })
}

const SUMS = [
  'window_min',
  'active_min',
  'focus_min',
  'meeting_min',
  'idle_min',
  'locked_min',
  'paused_min',
  'unknown_min',
  'unanalysed_min',
  'context_switches',
  'episodes',
] as const

const sumMaps = (maps: readonly Minutes[]): Minutes => {
  const out: Minutes = {}
  for (const m of maps) for (const [k, v] of Object.entries(m)) add(out, k, v)
  return out
}

export function weekRow(
  days: readonly { id: string; metrics: Record<string, unknown> }[],
  builtAt: string,
): Week | null {
  const first = days[0]
  if (!first) return null
  const num = (m: Record<string, unknown>, k: string) => (typeof m[k] === 'number' ? m[k] : 0)
  const maps = (k: string) => days.map((d) => (d.metrics[k] ?? {}) as Minutes)
  const apps: Minutes = {}
  for (const d of days) {
    for (const a of (d.metrics.top_apps ?? []) as { app: string; min: number }[])
      add(apps, a.app, a.min)
  }
  const metrics: Record<string, unknown> = {
    days: days.length,
    ...Object.fromEntries(
      SUMS.map((k) => [k, round(days.reduce((n, d) => n + num(d.metrics, k), 0))]),
    ),
    longest_focus_min: Math.max(0, ...days.map((d) => num(d.metrics, 'longest_focus_min'))),
    unknown_by: sumMaps(maps('unknown_by')),
    category_min: sumMaps(maps('category_min')),
    project_min: sumMaps(maps('project_min')),
    top_apps: Object.entries(apps)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, TOP_APPS)
      .map(([app, min]) => ({ app, min })),
  }
  return {
    id: isoWeekId(first.id),
    start_day: mondayOf(first.id),
    metrics,
    deltas: {},
    digest: null,
    source_ids: [],
    prompt_version: PROMPT_VERSION,
    model: MODEL,
    built_at: builtAt,
  }
}
