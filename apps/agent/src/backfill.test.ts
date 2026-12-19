import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pendingWindows } from './backfill.ts'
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
