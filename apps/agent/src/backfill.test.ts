import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { backfillDue, pendingWindows } from './backfill.ts'
import { batchKey } from './batch.ts'
import { openStore, type Store } from './store.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
const NOW = new Date('2026-12-19T12:00:00Z')
let dir = ''
let store: Store

async function frameAt(ts: string, onDisk = true): Promise<void> {
  const path = `shots/${ts.replace(/[:.]/g, '-')}.webp`
  if (onDisk) await writeFile(join(dir, path), 'x')
  store.addFrame({
    id: ts,
    tick_id: 't',
    ts,
    monitor: 1,
    focused: true,
    width: 1,
    height: 1,
    path,
    sha1: 'x',
  })
}

beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'backfill-'))
  await mkdir(join(dir, 'shots'))
  store = openStore(join(dir, 'agent.db'))
})
afterEach(async () => {
  store.close()
  await rm(dir, { recursive: true, force: true })
})

describe('pendingWindows', () => {
  it('returns skipped and failed windows newest first, leaving done, exhausted and missing ones', async () => {
    await frameAt('2026-12-01T01:01:00.000Z')
    await frameAt('2026-12-10T01:01:00.000Z')
    await frameAt('2026-12-15T01:01:00.000Z')
    await frameAt('2026-12-16T01:01:00.000Z')
    await frameAt('2026-12-17T01:01:00.000Z', false)
    await frameAt('2026-12-18T01:01:00.000Z')
    await frameAt('2026-11-01T01:01:00.000Z')
    const set = (id: string, status: string, attempts: number) =>
      store.set(batchKey(id), JSON.stringify({ status, attempts, error: null }))
    set('b-2026-12-10T01:00Z', 'done', 1)
    set('b-2026-12-15T01:00Z', 'failed', 3)
    set('b-2026-12-16T01:00Z', 'failed', 2)

    expect(pendingWindows(store, dir, NOW).map((w) => w.id)).toEqual([
      'b-2026-12-18T01:00Z',
      'b-2026-12-16T01:00Z',
      'b-2026-12-01T01:00Z',
    ])
  })

  it('caps one run at 40 windows', async () => {
    for (let i = 0; i < 45; i++) {
      const ts = new Date(Date.parse('2026-12-10T00:00:00Z') + i * 900_000 + 60_000).toISOString()
      await frameAt(ts)
    }
    const got = pendingWindows(store, dir, NOW)
    expect(got).toHaveLength(40)
    expect(got[0]?.from_ts).toBe('2026-12-10T11:00:00.000Z')
  })
})

describe('backfillDue', () => {
  const busy = { locked: false, idle_sec: 10 }
  const day = new Date('2026-12-19T08:00:00Z')
  const hourMs = 3_600_000

  it('runs while the screen is locked or idle', () => {
    expect(backfillDue(undefined, day, { locked: true, idle_sec: 0 })).toBe(true)
    expect(backfillDue(undefined, day, { locked: false, idle_sec: 300 })).toBe(true)
  })

  it('waits while the owner is working in the daytime', () => {
    expect(backfillDue(undefined, day, busy)).toBe(false)
  })

  it('runs between 01:00 and 06:00 IST even when the screen is busy', () => {
    expect(backfillDue(undefined, new Date('2026-12-18T19:30:00Z'), busy)).toBe(true)
    expect(backfillDue(undefined, new Date('2026-12-19T00:29:00Z'), busy)).toBe(true)
    expect(backfillDue(undefined, new Date('2026-12-18T19:29:00Z'), busy)).toBe(false)
    expect(backfillDue(undefined, new Date('2026-12-19T00:30:00Z'), busy)).toBe(false)
  })

  it('runs at most once an hour', () => {
    const idle = { locked: true, idle_sec: 0 }
    expect(backfillDue(day.getTime() - hourMs + 1, day, idle)).toBe(false)
    expect(backfillDue(day.getTime() - hourMs, day, idle)).toBe(true)
  })
})
