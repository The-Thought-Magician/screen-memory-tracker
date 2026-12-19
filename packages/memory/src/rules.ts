export const MIN_MS = 60_000
export const DAY_MS = 24 * 60 * MIN_MS
export const MARGIN_MS = 60 * MIN_MS

export const TICK_MIN = 2
export const TICK_JITTER = 1.5
export const CLOSE_AFTER_TICKS = 3
export const TITLE_SIMILARITY = 0.4

export const FOCUS_CATEGORIES: readonly string[] = [
  'Work',
  'Coding',
  'Writing',
  'Research',
  'Design',
]
export const FOCUS_GAP_MIN = 5
export const TOP_APPS = 5

export type Kind = 'focus' | 'meeting' | 'communication' | 'break' | 'other'

export const KIND_OF: Readonly<Record<string, Kind>> = {
  Work: 'focus',
  Coding: 'focus',
  Writing: 'focus',
  Research: 'focus',
  Design: 'focus',
  Meeting: 'meeting',
  Communication: 'communication',
  Break: 'break',
  Entertainment: 'break',
  Social: 'break',
}

export const GUESS_MIN_CARDS = 3
export const RECENT_DAYS = 2
export const DEFAULT_OFFSET_MIN = 330
export const SUMMARY_CAP = 600
export const SOURCE_CAP = 20

export const PROMPT_VERSION = 'memory-v1'
export const MODEL = 'code'
