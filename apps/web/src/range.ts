import { shiftDay } from './clock.ts'

export type Preset = 'today' | 'week' | 'month' | 'custom'

const SPAN_DAYS = { today: 0, week: 6, month: 29 } as const

export function presetOf(from: string, to: string, end: string): Preset {
  if (to !== end) return 'custom'
  for (const preset of ['today', 'week', 'month'] as const) {
    if (from === shiftDay(end, -SPAN_DAYS[preset])) return preset
  }
  return 'custom'
}

export function presetHref(preset: 'today' | 'week' | 'month', end: string): string {
  return `/metrics?from=${shiftDay(end, -SPAN_DAYS[preset])}&to=${end}`
}
