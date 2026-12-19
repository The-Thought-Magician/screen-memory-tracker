import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const file = (dataDir: string) => join(dataDir, 'paused')

// The paused file holds an ISO expiry, or nothing for a pause with no end.
export function isPaused(dataDir: string, now: Date): boolean {
  const path = file(dataDir)
  if (!existsSync(path)) return false
  const until = Date.parse(readFileSync(path, 'utf8').trim())
  return Number.isNaN(until) || until > now.getTime()
}

export function pauseFor(dataDir: string, now: Date, minutes?: number): string | null {
  const until = minutes === undefined ? null : new Date(now.getTime() + minutes * 60_000)
  writeFileSync(file(dataDir), until ? until.toISOString() : '')
  return until ? until.toISOString() : null
}

export function resume(dataDir: string): void {
  rmSync(file(dataDir), { force: true })
}
