const DAY_START_HOUR = 4
const MIN_MS = 60_000
const HOUR_MS = 60 * MIN_MS
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function parse(utcIso: string): number {
  const ms = Date.parse(utcIso)
  if (Number.isNaN(ms)) throw new RangeError(`invalid timestamp: ${utcIso}`)
  return ms
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

function ymd(d: Date): string {
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
}

export function logicalDay(utcIso: string, offsetMin: number): string {
  const shifted = parse(utcIso) + offsetMin * MIN_MS - DAY_START_HOUR * HOUR_MS
  return ymd(new Date(shifted))
}

export function dayBounds(day: string, offsetMin: number): { from: string; to: string } {
  const m = DAY_RE.exec(day)
  if (!m) throw new RangeError(`invalid day: ${day}`)
  const localStart = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), DAY_START_HOUR)
  const from = localStart - offsetMin * MIN_MS
  return { from: new Date(from).toISOString(), to: new Date(from + 24 * HOUR_MS).toISOString() }
}

function zoneLabel(offsetMin: number): string {
  if (offsetMin === 330) return 'IST'
  const abs = Math.abs(offsetMin)
  return `UTC${offsetMin < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
}

export function formatLocal(utcIso: string, offsetMin: number): string {
  const d = new Date(parse(utcIso) + offsetMin * MIN_MS)
  const weekday = WEEKDAYS[d.getUTCDay()]
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
  return `${weekday} ${ymd(d)} ${time} ${zoneLabel(offsetMin)}`
}
