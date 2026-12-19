import { logicalDay } from '@smt/db'
import { addDays, isoWeekId, mondayOf } from '@smt/memory'
import { IST_OFFSET_MIN } from '../prompts/card.ts'

const CLOSED_DAYS = 7
const FROM_MIN = 4 * 60 + 30
const TO_MIN = 9 * 60
const IDLE_SEC = 300

export type Screen = { locked: boolean; idle_sec: number }

export const today = (now: Date): string => logicalDay(now.toISOString(), IST_OFFSET_MIN)

// The last 7 closed logical days, newest first.
export function closedDays(now: Date): string[] {
  const first = today(now)
  return Array.from({ length: CLOSED_DAYS }, (_, i) => addDays(first, -(i + 1)))
}

// The latest week whose Sunday logical day has closed: it opens at Monday 04:00 IST.
export function lastWeek(now: Date): { id: string; monday: string } {
  const monday = addDays(mondayOf(today(now)), -7)
  return { id: isoWeekId(monday), monday }
}

export function nightlyDue(now: Date, screen: Screen): boolean {
  const minute = (now.getUTCHours() * 60 + now.getUTCMinutes() + IST_OFFSET_MIN) % (24 * 60)
  const quiet = minute >= FROM_MIN && minute < TO_MIN
  return quiet || screen.locked || screen.idle_sec >= IDLE_SEC
}
