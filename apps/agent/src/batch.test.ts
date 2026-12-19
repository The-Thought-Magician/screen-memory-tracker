import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Frame } from '@smt/db'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { batchKey, pickFrames, planBatches, windowAt } from './batch.ts'
import { openStore, type Store } from './store.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
const NOW = new Date('2026-12-19T07:00:00Z')
let dir = ''
let store: Store

const frame = (id: string, ts: string, monitor = 1, focused = monitor === 1): Frame => ({
  id,
  tick_id: `t-${id}`,
  ts,
  monitor,
  focused,
  width: 10,
  height: 5,
  path: `shots/${id}.webp`,
  sha1: 'x',
})

beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'batch-'))
  store = openStore(join(dir, 'agent.db'))
})
afterEach(async () => {
  store.close()
  await rm(dir, { recursive: true, force: true })
})

describe('windowAt', () => {
  it('names the window after its start so a re-run gets the same id', () => {
    const w = windowAt(Date.parse('2026-12-19T06:15:00Z'))
    expect(w).toEqual({
      id: 'b-2026-12-19T06:15Z',
      from_ts: '2026-12-19T06:15:00.000Z',
      to_ts: '2026-12-19T06:30:00.000Z',
    })
  })
})

describe('planBatches', () => {
  it('returns closed quarter-hour windows that have a changed frame, oldest first', () => {
    store.addFrame(frame('b', '2026-12-19T06:31:10.000Z'))
    store.addFrame(frame('a1', '2026-12-19T06:02:00.000Z'))
    store.addFrame(frame('a2', '2026-12-19T06:14:59.000Z'))
    expect(planBatches(store, NOW).map((w) => w.id)).toEqual([
      'b-2026-12-19T06:00Z',
      'b-2026-12-19T06:30Z',
    ])
  })

  it('gives no call to a window without frames, such as one of idle or locked ticks', () => {
    store.enqueue('ticks', { id: 't1', ts: '2026-12-19T06:02:00.000Z', state: 'idle' })
    expect(planBatches(store, NOW)).toEqual([])
  })

  it('leaves the window that is still open', () => {
    store.addFrame(frame('open', '2026-12-19T07:05:00.000Z'))
    expect(planBatches(store, new Date('2026-12-19T07:10:00Z'))).toEqual([])
  })

  it('skips done windows and windows that used all 3 attempts, keeps retryable ones', () => {
    store.addFrame(frame('a', '2026-12-19T06:01:00.000Z'))
    store.addFrame(frame('b', '2026-12-19T06:16:00.000Z'))
    store.addFrame(frame('c', '2026-12-19T06:31:00.000Z'))
    store.addFrame(frame('d', '2026-12-19T06:46:00.000Z'))
    const set = (id: string, status: string, attempts: number) =>
      store.set(batchKey(id), JSON.stringify({ status, attempts, error: null }))
    set('b-2026-12-19T06:00Z', 'done', 1)
    set('b-2026-12-19T06:15Z', 'failed', 3)
    set('b-2026-12-19T06:30Z', 'failed', 1)
    set('b-2026-12-19T06:45Z', 'pending', 0)
    expect(planBatches(store, NOW).map((w) => w.id)).toEqual([
      'b-2026-12-19T06:30Z',
      'b-2026-12-19T06:45Z',
    ])
  })

  it('ignores windows older than the live lookback', () => {
    store.addFrame(frame('old', '2026-12-19T00:01:00.000Z'))
    expect(planBatches(store, NOW)).toEqual([])
  })
})

describe('pickFrames', () => {
  const many = (n: number, otherAt: number[] = []) =>
    Array.from({ length: n }, (_, i) =>
      frame(
        `f${i}`,
        new Date(Date.parse('2026-12-19T06:00:00Z') + i * 30_000).toISOString(),
        otherAt.includes(i) ? 2 : 1,
      ),
    )

  it('returns everything when there are 8 or fewer', () => {
    const frames = many(8)
    expect(pickFrames(frames)).toEqual(frames)
    expect(pickFrames([])).toEqual([])
  })

  it('keeps the first and last frame and spreads the rest over time', () => {
    const picked = pickFrames(many(20))
    expect(picked).toHaveLength(8)
    expect(picked[0]?.id).toBe('f0')
    expect(picked.at(-1)?.id).toBe('f19')
    const gaps = picked.slice(1).map((f, i) => Date.parse(f.ts) - Date.parse(picked[i]?.ts ?? ''))
    expect(Math.max(...gaps)).toBeLessThanOrEqual(120_000)
  })

  it('prefers focused frames and still takes one frame of the other monitor', () => {
    const picked = pickFrames(many(24, [9, 10, 11]))
    expect(picked).toHaveLength(8)
    expect(picked.filter((f) => !f.focused)).toHaveLength(1)
  })

  it('does not add a second other-monitor frame when the first or last already is one', () => {
    const picked = pickFrames(many(24, [0, 12]))
    expect(picked.filter((f) => !f.focused).map((f) => f.id)).toEqual(['f0'])
  })

  it('falls back to unfocused frames when focused ones run out', () => {
    const frames = many(12, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    expect(pickFrames(frames)).toHaveLength(8)
  })
})
