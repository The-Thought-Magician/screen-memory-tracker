import type { Tick } from '@smt/db'
import { DAY_MS, DEFAULT_OFFSET_MIN, MIN_MS } from './rules.ts'

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

const pad = (n: number) => String(n).padStart(2, '0')
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`)

export const addDays = (day: string, n: number): string =>
  new Date(dayMs(day) + n * DAY_MS).toISOString().slice(0, 10)

export const weekday = (day: string): number => new Date(dayMs(day)).getUTCDay()

export const mondayOf = (day: string): string => addDays(day, -((weekday(day) + 6) % 7))

export const isRealDay = (day: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(dayMs(day)).toISOString().startsWith(day)

export function isoWeekId(day: string): string {
  const thursday = addDays(mondayOf(day), 3)
  const year = thursday.slice(0, 4)
  const n = Math.floor((dayMs(thursday) - dayMs(`${year}-01-01`)) / DAY_MS / 7) + 1
  return `${year}-W${pad(n)}`
}

export function zoneLabel(offsetMin: number): string {
  if (offsetMin === 330) return 'IST'
  const abs = Math.abs(offsetMin)
  return `UTC${offsetMin < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

const local = (utcIso: string, offsetMin: number) =>
  new Date(Date.parse(utcIso) + offsetMin * MIN_MS)
const clock = (d: Date) => `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`

export function span(startIso: string, endIso: string, offsetMin: number): string {
  const s = local(startIso, offsetMin)
  const date = `${WEEKDAYS[s.getUTCDay()]} ${s.getUTCDate()} ${MONTHS[s.getUTCMonth()]} ${s.getUTCFullYear()}`
  return `${date}, ${clock(s)} to ${clock(local(endIso, offsetMin))} ${zoneLabel(offsetMin)}`
}

export function offsetAt(ticks: readonly Tick[], utcIso: string): number {
  let found: Tick | undefined
  for (const t of ticks) {
    if (t.ts > utcIso) break
    found = t
  }
  return (found ?? ticks[0])?.tz_offset_min ?? DEFAULT_OFFSET_MIN
}
