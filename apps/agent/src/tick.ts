import type { Coverage, Frame, Tick, TickState } from '@smt/db'
import type { Change } from './change.ts'
import { saveShot } from './shots.ts'
import type { Store } from './store.ts'
import type { Desk } from './worker.ts'

const IDLE_SEC = 300
const ASLEEP_MS = 6 * 60_000

export type TickDeps = {
  desk: Desk
  change: Change
  store: Store
  dataDir: string
  paused(): boolean
  newId(): string
}

const OPEN = 'open_coverage'
export const LAST = 'last_tick_ts'

function cover(deps: TickDeps, row: Coverage): void {
  deps.store.enqueue('coverage', row)
}

// Closes coverage left open by a run that died, then opens a new agent_up row.
export function startCoverage(deps: TickDeps, now: Date): void {
  const { store } = deps
  const stale = store.get(OPEN)
  const last = store.get(LAST)
  if (stale) {
    const open = JSON.parse(stale) as Coverage
    cover(deps, { ...open, to_ts: last ?? open.from_ts })
    if (last) {
      cover(deps, { id: deps.newId(), from_ts: last, to_ts: now.toISOString(), kind: 'agent_down' })
    }
  }
  const up: Coverage = {
    id: deps.newId(),
    from_ts: now.toISOString(),
    to_ts: null,
    kind: 'agent_up',
  }
  cover(deps, up)
  store.set(OPEN, JSON.stringify(up))
  store.set(LAST, null)
}

export function stopCoverage(deps: TickDeps, now: Date): void {
  const open = deps.store.get(OPEN)
  if (!open) return
  cover(deps, { ...(JSON.parse(open) as Coverage), to_ts: now.toISOString() })
  deps.store.set(OPEN, null)
}

function stateOf(locked: boolean, paused: boolean, idleSec: number): TickState {
  if (locked) return 'locked'
  if (paused) return 'paused'
  return idleSec >= IDLE_SEC ? 'idle' : 'active'
}

async function capture(deps: TickDeps, tick: Tick, now: Date): Promise<Frame[] | 'locked'> {
  const grabs = []
  for (const monitor of await deps.desk.monitors()) {
    const grab = await deps.desk.capture(monitor.id)
    if (grab.locked) return 'locked'
    grabs.push({ monitor: monitor.id, jpeg: grab.jpeg })
  }
  const frames: Frame[] = []
  for (const { monitor, jpeg } of grabs) {
    if (!(await deps.change.changed(monitor, jpeg))) continue
    const focused = monitor === tick.fg_monitor
    frames.push(
      await saveShot(deps.dataDir, {
        id: deps.newId(),
        tick_id: tick.id,
        ts: now,
        monitor,
        focused,
        jpeg,
      }),
    )
  }
  return frames
}

export async function runTick(deps: TickDeps, now: Date): Promise<Tick> {
  const { store } = deps
  const desk = await deps.desk.state()
  const state = stateOf(desk.locked, deps.paused(), desk.idle_sec)
  const fg = state === 'locked' || state === 'paused' ? null : desk.fg
  const tick: Tick = {
    id: deps.newId(),
    ts: now.toISOString(),
    tz_offset_min: desk.tz_offset_min,
    state,
    idle_sec: desk.idle_sec,
    fg_monitor: fg?.monitor ?? null,
    fg_app: fg?.app ?? null,
    fg_title: fg?.title ?? null,
    fg_url: null,
    changed: false,
    frame_ids: [],
  }
  const frames = state === 'active' ? await capture(deps, tick, now) : []
  if (frames === 'locked') {
    tick.state = 'locked'
    tick.fg_monitor = tick.fg_app = tick.fg_title = null
  } else {
    tick.changed = frames.length > 0
    tick.frame_ids = frames.map((f) => f.id)
  }

  const last = store.get(LAST)
  if (last && now.getTime() - Date.parse(last) > ASLEEP_MS) {
    cover(deps, { id: deps.newId(), from_ts: last, to_ts: tick.ts, kind: 'asleep' })
  }
  if (frames !== 'locked') {
    for (const frame of frames) {
      store.addFrame(frame)
      store.enqueue('frames', frame)
    }
  }
  store.enqueue('ticks', tick)
  store.set(LAST, tick.ts)
  return tick
}
