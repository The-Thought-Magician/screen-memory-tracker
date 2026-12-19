import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Frame } from '@smt/db'
import { openStore, type Store } from './store.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
let dir = ''
let store: Store

const frame = (id: string, ts: string, monitor = 1): Frame => ({
  id,
  tick_id: 't',
  ts,
  monitor,
  focused: monitor === 1,
  width: 10,
  height: 5,
  path: `shots/${id}.webp`,
  sha1: 'abc',
})

beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'store-'))
  store = openStore(join(dir, 'agent.db'), () => new Date('2026-12-19T10:00:00Z'))
})
afterEach(async () => {
  store.close()
  await rm(dir, { recursive: true, force: true })
})

describe('outbox', () => {
  it('queues rows, hands out the unsent ones in order and marks them sent', () => {
    store.enqueue('ticks', { id: 'a' })
    store.enqueue('frames', { id: 'b' })
    store.enqueue('coverage', { id: 'c' })
    const first = store.takeUnsent(2)
    expect(first.map((r) => [r.table_name, JSON.parse(r.row_json)])).toEqual([
      ['ticks', { id: 'a' }],
      ['frames', { id: 'b' }],
    ])
    expect(first[0]?.created_at).toBe('2026-12-19T10:00:00.000Z')
    store.markSent(first.map((r) => r.id))
    const rest = store.takeUnsent(10)
    expect(rest.map((r) => r.table_name)).toEqual(['coverage'])
    expect(rest[0]?.sent_at).toBeNull()
  })

  it('survives a reopen', () => {
    store.enqueue('ticks', { id: 'a' })
    store.close()
    store = openStore(join(dir, 'agent.db'))
    expect(store.takeUnsent(10)).toHaveLength(1)
  })

  it('stamps the real clock by default', () => {
    store.close()
    store = openStore(join(dir, 'agent.db'))
    store.enqueue('ticks', { id: 'a' })
    expect(store.takeUnsent(1)[0]?.created_at.startsWith('20')).toBe(true)
  })
})

describe('frames', () => {
  it('finds frames in a half-open time range, in time order', () => {
    store.addFrame(frame('late', '2026-12-19T10:04:00.000Z'))
    store.addFrame(frame('m2', '2026-12-19T10:02:00.000Z', 2))
    store.addFrame(frame('m1', '2026-12-19T10:02:00.000Z', 1))
    store.addFrame(frame('edge', '2026-12-19T10:15:00.000Z'))
    store.addFrame(frame('early', '2026-12-19T09:59:00.000Z'))
    const found = store.framesBetween('2026-12-19T10:00:00.000Z', '2026-12-19T10:15:00.000Z')
    expect(found.map((f) => f.id)).toEqual(['m1', 'm2', 'late'])
    expect(found[0]).toEqual(frame('m1', '2026-12-19T10:02:00.000Z', 1))
    expect(found[1]?.focused).toBe(false)
  })
})

describe('kv', () => {
  it('sets, replaces and clears a value', () => {
    expect(store.get('k')).toBeUndefined()
    store.set('k', 'one')
    store.set('k', 'two')
    expect(store.get('k')).toBe('two')
    store.set('k', null)
    expect(store.get('k')).toBeUndefined()
  })
})
