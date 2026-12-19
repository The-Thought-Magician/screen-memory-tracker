const MIN_MS = 60_000

export function iso(v: unknown): string {
  return (v instanceof Date ? v : new Date(String(v))).toISOString()
}

export function clock(utcIso: string, offsetMin: number): string {
  return new Date(Date.parse(utcIso) + offsetMin * MIN_MS).toISOString().slice(11, 16)
}

export function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

export const isDay = (v: string): boolean =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
