import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { openWindows, type Window } from './batch.ts'
import type { Store } from './store.ts'

const DAYS = 30
const PER_RUN = 40

// Windows that were skipped, left pending or failed fewer than 3 times, newest first,
// whose screenshots are still on disk.
export function pendingWindows(store: Store, dataDir: string, now: Date): Window[] {
  const since = now.getTime() - DAYS * 86_400_000
  return openWindows(store, since, now)
    .filter(({ frames }) => frames.some((f) => existsSync(join(dataDir, f.path))))
    .map((o) => o.window)
    .reverse()
    .slice(0, PER_RUN)
}

const BACKFILL_GAP_MS = 3_600_000
const IST_MIN = 330
const NIGHT_FROM = 1
const NIGHT_TO = 6
const IDLE_SEC = 300

export type Screen = { locked: boolean; idle_sec: number }

// At most once an hour, and only while the screen is locked or idle, or between 01:00 and 06:00 IST.
export function backfillDue(lastRun: number | undefined, now: Date, screen: Screen): boolean {
  if (lastRun !== undefined && now.getTime() - lastRun < BACKFILL_GAP_MS) return false
  const hour = new Date(now.getTime() + IST_MIN * 60_000).getUTCHours()
  const night = hour >= NIGHT_FROM && hour < NIGHT_TO
  return night || screen.locked || screen.idle_sec >= IDLE_SEC
}
