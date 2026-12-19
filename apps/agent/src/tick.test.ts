import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Coverage, Frame, Tick } from '@smt/db'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Change } from './change.ts'
import { openStore, type Store } from './store.ts'
import { runTick, startCoverage, stopCoverage, type TickDeps } from './tick.ts'
import type { Desk, DeskState, Grab } from './worker.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
let dir = ''
let store: Store
let jpeg: Buffer

const monitors = [
  { id: 1, left: 0, top: 0, width: 64, height: 36, primary: true, dpi: 96 },
  { id: 2, left: -64, top: 0, width: 64, height: 36, primary: false, dpi: 96 },
]

type Setup = {
  state?: Partial<DeskState>
  paused?: boolean
  locksOnCapture?: boolean
  changed?: (monitor: number) => boolean
}

function deps(setup: Setup = {}): TickDeps {
  let n = 0
  const state: DeskState = {
    locked: false,
    idle_sec: 10,
    tz_offset_min: 330,
    fg: { monitor: 2, app: 'code.exe', title: 'smt' },
    ...setup.state,
  }
  const desk: Desk = {
    monitors: async () => monitors,
    state: async () => state,
    capture: async (): Promise<Grab> =>
      setup.locksOnCapture ? { locked: true } : { locked: false, width: 64, height: 36, jpeg },
    close: () => undefined,
  }
  const change: Change = { changed: async (monitor) => setup.changed?.(monitor) ?? true }
  return {
    desk,
    change,
    store,
    dataDir: dir,
    paused: () => setup.paused ?? false,
    newId: () => `id${++n}`,
  }
}

const queued = <T>(table: string): T[] =>
  store
    .takeUnsent(1000)
    .filter((r) => r.table_name === table)
    .map((r) => JSON.parse(r.row_json) as T)

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 19, 10, minutes, 0))

beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'tick-'))
  store = openStore(join(dir, 'agent.db'))
  jpeg = await sharp({ create: { width: 64, height: 36, channels: 3, background: '#808080' } })
    .jpeg()
    .toBuffer()
})
afterEach(async () => {
  store.close()
  await rm(dir, { recursive: true, force: true })
})

describe('tick state', () => {
  it('is active with a recent input, using the Windows offset', async () => {
    const tick = await runTick(deps(), at(0))
    expect(tick).toMatchObject({
      state: 'active',
      tz_offset_min: 330,
      idle_sec: 10,
      fg_monitor: 2,
      fg_app: 'code.exe',
      fg_title: 'smt',
      fg_url: null,
      ts: '2026-12-19T10:00:00.000Z',
    })
  })

  it('is idle from 300 seconds without input, not before', async () => {
    expect((await runTick(deps({ state: { idle_sec: 299 } }), at(0))).state).toBe('active')
    const tick = await runTick(deps({ state: { idle_sec: 300 } }), at(2))
    expect(tick.state).toBe('idle')
    expect(tick.changed).toBe(false)
    expect(tick.fg_app).toBe('code.exe')
  })

  it('is locked when Windows says so, with no window and no frame', async () => {
    const tick = await runTick(deps({ state: { locked: true, idle_sec: 900, fg: null } }), at(0))
    expect(tick).toMatchObject({ state: 'locked', fg_app: null, changed: false, frame_ids: [] })
  })

  it('is paused when the pause flag is set, and records no window', async () => {
    const tick = await runTick(deps({ paused: true }), at(0))
    expect(tick).toMatchObject({ state: 'paused', fg_app: null, fg_title: null, frame_ids: [] })
  })

  it('locked beats paused, and paused beats idle', async () => {
    const both = await runTick(deps({ paused: true, state: { locked: true, fg: null } }), at(0))
    expect(both.state).toBe('locked')
    const idle = await runTick(deps({ paused: true, state: { idle_sec: 999 } }), at(2))
    expect(idle.state).toBe('paused')
  })

  it('turns into locked when a capture finds the desktop locked, and keeps no frame', async () => {
    const tick = await runTick(deps({ locksOnCapture: true }), at(0))
    expect(tick).toMatchObject({ state: 'locked', fg_app: null, changed: false, frame_ids: [] })
    expect(queued<Frame>('frames')).toEqual([])
  })

  it('keeps a missing foreground window as nulls', async () => {
    const tick = await runTick(deps({ state: { fg: null } }), at(0))
    expect(tick).toMatchObject({ fg_monitor: null, fg_app: null, fg_title: null })
  })
})

describe('tick frames', () => {
  it('saves a frame per changed monitor and marks the focused one', async () => {
    const tick = await runTick(deps(), at(0))
    expect(tick.changed).toBe(true)
    expect(tick.frame_ids).toEqual(['id2', 'id3'])
    const frames = queued<Frame>('frames')
    expect(frames.map((f) => [f.monitor, f.focused, f.tick_id])).toEqual([
      [1, false, 'id1'],
      [2, true, 'id1'],
    ])
    expect(frames[0]?.path).toBe('shots/2026/12/19/100000-m1.webp')
    expect(
      store.framesBetween('2026-12-19T10:00:00.000Z', '2026-12-19T10:01:00.000Z'),
    ).toHaveLength(2)
  })

  it('stores only the monitors that changed', async () => {
    const tick = await runTick(deps({ changed: (m) => m === 2 }), at(0))
    expect(tick.frame_ids).toHaveLength(1)
    expect(queued<Frame>('frames')[0]?.monitor).toBe(2)
  })

  it('marks the tick unchanged when no monitor changed', async () => {
    const tick = await runTick(deps({ changed: () => false }), at(0))
    expect(tick).toMatchObject({ changed: false, frame_ids: [] })
  })

  it('queues the tick row', async () => {
    const tick = await runTick(deps({ changed: () => false }), at(0))
    expect(queued<Tick>('ticks')).toEqual([tick])
  })
})

describe('coverage', () => {
  it('opens agent_up on start and closes it on stop', () => {
    const d = deps()
    startCoverage(d, at(0))
    stopCoverage(d, at(30))
    expect(queued<Coverage>('coverage')).toEqual([
      { id: 'id1', from_ts: '2026-12-19T10:00:00.000Z', to_ts: null, kind: 'agent_up' },
      {
        id: 'id1',
        from_ts: '2026-12-19T10:00:00.000Z',
        to_ts: '2026-12-19T10:30:00.000Z',
        kind: 'agent_up',
      },
    ])
  })

  it('does nothing on a second stop', () => {
    const d = deps()
    startCoverage(d, at(0))
    stopCoverage(d, at(1))
    stopCoverage(d, at(2))
    expect(queued<Coverage>('coverage')).toHaveLength(2)
  })

  it('records asleep when the gap since the last tick is over 6 minutes', async () => {
    const d = deps({ changed: () => false })
    startCoverage(d, at(0))
    await runTick(d, at(0))
    await runTick(d, at(2))
    await runTick(d, at(8))
    expect(queued<Coverage>('coverage').filter((c) => c.kind === 'asleep')).toEqual([])
    await runTick(d, at(15))
    expect(queued<Coverage>('coverage').filter((c) => c.kind === 'asleep')).toEqual([
      { id: 'id6', from_ts: at(8).toISOString(), to_ts: at(15).toISOString(), kind: 'asleep' },
    ])
  })

  it('does not call a first tick asleep', async () => {
    const d = deps({ changed: () => false })
    startCoverage(d, at(0))
    await runTick(d, at(30))
    expect(queued<Coverage>('coverage').some((c) => c.kind === 'asleep')).toBe(false)
  })

  it('closes coverage left open by a crash and records the downtime', async () => {
    const d = deps({ changed: () => false })
    startCoverage(d, at(0))
    await runTick(d, at(2))
    startCoverage(d, at(20))
    const rows = queued<Coverage>('coverage')
    expect(rows[1]).toEqual({
      id: 'id1',
      from_ts: at(0).toISOString(),
      to_ts: at(2).toISOString(),
      kind: 'agent_up',
    })
    expect(rows[2]).toMatchObject({
      kind: 'agent_down',
      from_ts: at(2).toISOString(),
      to_ts: at(20).toISOString(),
    })
    expect(rows[3]).toMatchObject({ kind: 'agent_up', from_ts: at(20).toISOString(), to_ts: null })
    await runTick(d, at(22))
    expect(queued<Coverage>('coverage').some((c) => c.kind === 'asleep')).toBe(false)
  })

  it('closes a crashed run that never ticked at its own start', () => {
    const d = deps()
    startCoverage(d, at(0))
    startCoverage(d, at(5))
    const rows = queued<Coverage>('coverage')
    expect(rows[1]).toMatchObject({ id: 'id1', to_ts: at(0).toISOString() })
    expect(rows.some((c) => c.kind === 'agent_down')).toBe(false)
  })
})
