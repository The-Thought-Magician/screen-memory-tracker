import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Frame } from '@smt/db'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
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

describe('logged', () => {
  it('reads queued rows of one table by a time field, the latest version of each id', () => {
    store.enqueue('ticks', { id: 'a', ts: '2026-12-19T06:00:00.000Z' })
    store.enqueue('ticks', { id: 'b', ts: '2026-12-19T06:10:00.000Z' })
    store.enqueue('ticks', { id: 'c', ts: '2026-12-19T07:00:00.000Z' })
    store.enqueue('cards', { id: 'a', end_ts: '2026-12-19T06:05:00.000Z' })
    store.enqueue('cards', { id: 'a', end_ts: '2026-12-19T06:06:00.000Z', v: 2 })
    store.markSent([1])
    const ticks = store.logged(
      'ticks',
      'ts',
      '2026-12-19T06:00:00.000Z',
      '2026-12-19T06:15:00.000Z',
    )
    expect(ticks.map((t) => t.id)).toEqual(['a', 'b'])
    const cards = store.logged(
      'cards',
      'end_ts',
      '2026-12-19T06:00:00.000Z',
      '2026-12-19T07:00:00.000Z',
    )
    expect(cards).toEqual([{ id: 'a', end_ts: '2026-12-19T06:06:00.000Z', v: 2 }])
  })
})

describe('outbox upkeep', () => {
  it('counts rows by table and keeps the newest row of a table', () => {
    store.enqueue('batches', { id: 'a', n: 1 })
    store.enqueue('ticks', { id: 'b' })
    store.enqueue('batches', { id: 'a', n: 2 })
    store.markSent([store.takeUnsent(1)[0]?.id ?? 0])
    expect(store.counts()).toEqual([
      { table_name: 'batches', unsent: 1, sent: 1 },
      { table_name: 'ticks', unsent: 1, sent: 0 },
    ])
    expect(store.latest('batches')).toEqual({ id: 'a', n: 2 })
    expect(store.latest('cards')).toBeUndefined()
  })

  it('drops only sent rows created before the cutoff', () => {
    store.enqueue('ticks', { id: 'a' })
    store.enqueue('ticks', { id: 'b' })
    store.markSent([store.takeUnsent(1)[0]?.id ?? 0])
    expect(store.dropSent('2026-12-19T09:00:00.000Z')).toBe(0)
    expect(store.dropSent('2026-12-19T11:00:00.000Z')).toBe(1)
    expect(store.takeUnsent(10)).toHaveLength(1)
  })
})

describe('frame lookup', () => {
  it('finds a frame by id and returns nothing for an unknown id', () => {
    store.addFrame(frame('f1', '2026-12-19T09:00:00Z', 2))
    expect(store.frame('f1')).toEqual(frame('f1', '2026-12-19T09:00:00Z', 2))
    expect(store.frame('nope')).toBeUndefined()
  })
})
