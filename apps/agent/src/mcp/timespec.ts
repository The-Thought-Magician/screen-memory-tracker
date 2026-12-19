import { dayBounds, logicalDay } from '@smt/db/time'

export const IST_MIN = 330
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
const DAY_PATTERN = '\\d{4}-\\d{2}-\\d{2}'
const ISO = `${DAY_PATTERN}(?:[t ]\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:z|[+-]\\d{2}:?\\d{2})?)?`
const ISO_ONE = new RegExp(`^${ISO}$`, 'i')
const ISO_RANGE = new RegExp(`^(${ISO})\\s*(?:/|\\.\\.|\\bto\\b)\\s*(${ISO})$`, 'i')
const ISO_PARTS =
  /^(\d{4}-\d{2}-\d{2})[t ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(z|[+-]\d{2}:?\d{2})?$/i

const MONTHS: Record<string, number> = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
}

const WEEKDAYS: Record<string, number> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
}

// Hours after the 04:00 start of the logical day.
const PARTS: Record<string, [number, number]> = {
  morning: [0, 8],
  afternoon: [8, 13],
  evening: [13, 17],
  night: [17, 24],
}

export type Range = { from: string; to: string }
export type Edge = 'from' | 'to'

const pad = (n: number) => String(n).padStart(2, '0')
const dayMs = (day: string) => Date.parse(`${day}T00:00:00Z`)

function shift(day: string, days: number): string {
  return new Date(dayMs(day) + days * DAY_MS).toISOString().slice(0, 10)
}

function span(first: string, after: string): Range {
  return { from: dayBounds(first, IST_MIN).from, to: dayBounds(after, IST_MIN).from }
}

function monthSpan(year: number, month: number): Range {
  const first = `${year}-${pad(month)}-01`
  const next = month === 12 ? `${year + 1}-01-01` : `${year}-${pad(month + 1)}-01`
  return span(first, next)
}

function realDay(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day))
  const ok = d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day
  return ok ? d.toISOString().slice(0, 10) : null
}

function isoEdge(value: string, edge: Edge): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return dayBounds(value, IST_MIN)[edge]
  const parts = ISO_PARTS.exec(value)
  if (!parts) throw new RangeError(`not an ISO time: ${value}`)
  const zone = parts[3]?.replace(/^([+-]\d{2})(\d{2})$/, '$1:$2') ?? '+05:30'
  const ms = Date.parse(`${parts[1]}T${parts[2]}${zone}`)
  if (Number.isNaN(ms)) throw new RangeError(`not an ISO time: ${value}`)
  return new Date(ms).toISOString()
}

type Month = { kind: 'day'; day: string } | { kind: 'month'; year: number; month: number }

function monthSpec(text: string, today: string): Month | null {
  const m =
    /^(?:(\d{1,2})(?:st|nd|rd|th)? )?([a-z]+)(?: (\d{1,2})(?:st|nd|rd|th)?(?!\d))?(?: (\d{4}))?$/.exec(
      text,
    )
  const month = m?.[2] === undefined ? undefined : MONTHS[m[2]]
  if (!m || month === undefined) return null
  const todayYear = Number(today.slice(0, 4))
  const todayMonth = Number(today.slice(5, 7))
  const given = m[1] ?? m[3]
  if (m[1] !== undefined && m[3] !== undefined) return null
  const year = m[4] === undefined ? undefined : Number(m[4])
  if (given === undefined) {
    return { kind: 'month', year: year ?? (month > todayMonth ? todayYear - 1 : todayYear), month }
  }
  const make = (y: number) => realDay(y, month, Number(given))
  const day = year === undefined ? make(todayYear) : make(year)
  if (day === null) throw new RangeError(`no such date: ${text}`)
  if (year === undefined && day > today) {
    const earlier = make(todayYear - 1)
    if (earlier === null) throw new RangeError(`no such date: ${text}`)
    return { kind: 'day', day: earlier }
  }
  return { kind: 'day', day }
}

function weekdayDay(text: string, today: string): string | null {
  const m = /^(?:(last|this) )?([a-z]+)$/.exec(text)
  const target = m?.[2] === undefined ? undefined : WEEKDAYS[m[2]]
  if (!m || target === undefined) return null
  const back = (new Date(dayMs(today)).getUTCDay() - target + 7) % 7
  return shift(today, -(m[1] === 'last' && back === 0 ? 7 : back))
}

function singleDay(text: string, today: string): string | null {
  if (text === '' || text === 'this' || text === 'today') return today
  if (text === 'yesterday') return shift(today, -1)
  if (text === 'day before yesterday') return shift(today, -2)
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  const month = monthSpec(text, today)
  if (month?.kind === 'day') return month.day
  return weekdayDay(text, today)
}

function period(text: string, today: string, now: Date): Range | null {
  const calendar = /^(this|last|previous) (week|month|year)$/.exec(text)
  if (calendar) {
    const back = calendar[1] === 'this' ? 0 : 1
    const year = Number(today.slice(0, 4))
    const month = Number(today.slice(5, 7))
    if (calendar[2] === 'year') return span(`${year - back}-01-01`, `${year - back + 1}-01-01`)
    if (calendar[2] === 'month') {
      const index = year * 12 + month - 1 - back
      return monthSpan(Math.floor(index / 12), (index % 12) + 1)
    }
    const monday = shift(today, -((new Date(dayMs(today)).getUTCDay() + 6) % 7) - 7 * back)
    return span(monday, shift(monday, 7))
  }
  const trailing = /^(?:last|past) (?:(\d+) )?(day|week|month|hour)s?$/.exec(text)
  if (trailing) {
    const count = Number(trailing[1] ?? 1)
    if (trailing[2] === 'hour') {
      return {
        from: new Date(now.getTime() - count * HOUR_MS).toISOString(),
        to: now.toISOString(),
      }
    }
    const days = count * { day: 1, week: 7, month: 30 }[trailing[2] as 'day' | 'week' | 'month']
    return span(shift(today, 1 - days), shift(today, 1))
  }
  const month = monthSpec(text, today)
  return month?.kind === 'month' ? monthSpan(month.year, month.month) : null
}

export function isIso(value: string): boolean {
  return ISO_ONE.test(value.trim())
}

// Turns a phrase or ISO range into UTC bounds, [from, to), on 04:00 to 04:00 IST logical days.
export function resolveTime(spec: string, now: Date): Range {
  const raw = spec.trim()
  if (raw === '') throw new RangeError('empty time spec')
  const pair = ISO_RANGE.exec(raw)
  if (pair?.[1] !== undefined && pair[2] !== undefined) {
    return { from: isoEdge(pair[1], 'from'), to: isoEdge(pair[2], 'to') }
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return dayBounds(raw, IST_MIN)

  const today = logicalDay(now.toISOString(), IST_MIN)
  const words = raw
    .toLowerCase()
    .replace(/,/g, ' ')
    .replace(/\btonight\b/, 'today night')
    .replace(/\blast night\b/, 'yesterday night')
    .replace(/\b(?:in|on|during|the|of|at)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const partWord = /\b(morning|afternoon|evening|night)\b/.exec(words)?.[1]
  const rest = words
    .replace(/\b(morning|afternoon|evening|night)\b/, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (partWord === undefined) {
    const whole = period(rest, today, now)
    if (whole) return whole
  }
  const day = singleDay(rest, today)
  if (day === null) throw new RangeError(`cannot read time spec: ${spec}`)
  const bounds = dayBounds(day, IST_MIN)
  const hours = partWord === undefined ? undefined : PARTS[partWord]
  if (hours === undefined) return bounds
  const start = Date.parse(bounds.from)
  return {
    from: new Date(start + hours[0] * HOUR_MS).toISOString(),
    to: new Date(start + hours[1] * HOUR_MS).toISOString(),
  }
}

// A tool bound is either an ISO time or a phrase; a phrase gives its own start or end.
export function bound(value: string, now: Date, edge: Edge): string {
  const text = value.trim()
  return isIso(text) ? isoEdge(text, edge) : resolveTime(text, now)[edge]
}

export function boundsOf(from: string, to: string, now: Date): Range {
  return { from: bound(from, now, 'from'), to: bound(to, now, 'to') }
}

const PHRASES = [
  `${DAY_PATTERN}`,
  '(?:last|this|previous) (?:week|month|year)',
  '(?:last|past) \\d+ (?:days?|weeks?|hours?)',
  '(?:last|past) (?:day|week|month|hour)',
  'day before yesterday',
  '(?:yesterday|today|tonight|last night|this (?:morning|afternoon|evening))(?: (?:morning|afternoon|evening|night))?',
  `(?:(?:last|this) )?(?:${Object.keys(WEEKDAYS).join('|')})(?: (?:morning|afternoon|evening|night))?`,
  `(?:\\d{1,2}(?:st|nd|rd|th)? (?:of )?)?(?:${Object.keys(MONTHS).join('|')})(?: \\d{1,2}(?:st|nd|rd|th)?)?(?:,? \\d{4})?`,
]
const FINDER = new RegExp(`\\b(?:${PHRASES.join('|')})\\b`, 'gi')

// First phrase in a free-text question that reads as a time range, or null.
export function findTime(question: string, now: Date): Range | null {
  for (const hit of question.matchAll(FINDER)) {
    if (hit[0].toLowerCase() === 'may') continue
    try {
      return resolveTime(hit[0], now)
    } catch {}
  }
  return null
}
