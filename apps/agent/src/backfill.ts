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
