import type { Capture, Card, Episode, Tick } from '@smt/db'

export const IST = 330
const MIN_MS = 60_000

export const ist = (day: string, hm: string): string =>
  new Date(Date.parse(`${day}T${hm}:00Z`) - IST * MIN_MS).toISOString()

export const tick = (id: string, ts: string, over: Partial<Tick> = {}): Tick => ({
  id,
  ts,
  tz_offset_min: IST,
  state: 'active',
  idle_sec: 3,
  fg_monitor: 1,
  fg_app: 'Code.exe',
  fg_title: 'segment.ts - memory',
  fg_url: null,
  changed: true,
  frame_ids: [],
  ...over,
})

export function ticks(
  day: string,
  from: string,
  count: number,
  over: Partial<Tick> = {},
  prefix = 't',
): Tick[] {
  const start = Date.parse(ist(day, from))
  return Array.from({ length: count }, (_, i) =>
    tick(
      `${prefix}${from.replace(':', '')}-${i}`,
      new Date(start + i * 2 * MIN_MS).toISOString(),
      over,
    ),
  )
}

export const card = (id: string, start: string, end: string, over: Partial<Card> = {}): Card => ({
  id,
  batch_id: 'b1',
  start_ts: start,
  end_ts: end,
  category: 'Coding',
  title: 'Writing the segmenter',
  summary: 'Editing segment.ts in VS Code.',
  detail: '',
  apps: ['VS Code'],
  project_guess: null,
  frame_ids: [],
  prompt_version: 'card-v1',
  model: 'm',
  built_at: '2026-12-16T12:00:00.000Z',
  ...over,
})

export const capture = (frame_id: string, ts: string, over: Partial<Capture> = {}): Capture => ({
  frame_id,
  batch_id: 'b1',
  ts,
  activity: 'coding',
  apps: ['Code'],
  documents: [],
  urls: [],
  people: [],
  queries: [],
  action_items: [],
  promises: [],
  visible_text: '',
  retrieval_text: 'Wednesday 16 December 2026, 10:00 IST: coding',
  keywords: [],
  capture_quality: 'good',
  confidence: 0.9,
  ...over,
})

export const BUILT = '2026-12-16T12:00:00.000Z'

export const episode = (id: string, start_ts: string, over: Partial<Episode> = {}): Episode => ({
  id,
  start_ts,
  end_ts: start_ts,
  active_min: 0,
  wall_min: 0,
  key: 'k',
  kind: 'focus',
  capture_ids: [],
  interruptions: 0,
  project_id: null,
  title: 't',
  summary: '',
  retrieval_text: '',
  source_ids: [],
  prompt_version: 'memory-v1',
  model: 'code',
  built_at: BUILT,
  ...over,
})
