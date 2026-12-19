import type { Batch, Frame } from '@smt/db'
import type { Store } from './store.ts'

export const WINDOW_MS = 15 * 60_000
export const MAX_FRAMES = 8
export const MAX_ATTEMPTS = 3
const LIVE_LOOKBACK_MS = 6 * 3_600_000

export type Window = { id: string; from_ts: string; to_ts: string }
export type Open = { window: Window; frames: Frame[] }

export type BatchState = { status: Batch['status']; attempts: number; error: string | null }

export function batchKey(id: string): string {
  return `batch:${id}`
}

export function windowAt(startMs: number): Window {
  const from = new Date(startMs).toISOString()
  return {
    id: `b-${from.slice(0, 16)}Z`,
    from_ts: from,
    to_ts: new Date(startMs + WINDOW_MS).toISOString(),
  }
}

export function batchState(store: Store, id: string): BatchState | undefined {
  const raw = store.get(batchKey(id))
  return raw ? (JSON.parse(raw) as BatchState) : undefined
}

function retryable(state: BatchState | undefined): boolean {
  if (!state) return true
  return state.status !== 'done' && state.attempts < MAX_ATTEMPTS
}

// Closed windows with at least one changed frame that still need a call, oldest first.
export function openWindows(store: Store, sinceMs: number, now: Date): Open[] {
  const first = Math.floor(sinceMs / WINDOW_MS) * WINDOW_MS
  const last = Math.floor(now.getTime() / WINDOW_MS) * WINDOW_MS
  const frames = store.framesBetween(new Date(first).toISOString(), new Date(last).toISOString())
  const byWindow = new Map<number, Frame[]>()
  for (const frame of frames) {
    const start = Math.floor(Date.parse(frame.ts) / WINDOW_MS) * WINDOW_MS
    byWindow.set(start, [...(byWindow.get(start) ?? []), frame])
  }
  return [...byWindow.entries()]
    .sort(([a], [b]) => a - b)
    .map(([start, list]) => ({ window: windowAt(start), frames: list }))
    .filter(({ window }) => retryable(batchState(store, window.id)))
}

export function planBatches(store: Store, now: Date): Window[] {
  return openWindows(store, now.getTime() - LIVE_LOOKBACK_MS, now).map((o) => o.window)
}

// First and last frame always; the rest spread evenly in time, focused monitor first,
// and one frame of another monitor whenever one changed.
export function pickFrames(frames: Frame[], max = MAX_FRAMES): Frame[] {
  const first = frames[0]
  const last = frames.at(-1)
  if (!first || !last || frames.length <= max) return frames
  const time = (f: Frame) => Date.parse(f.ts)
  const span = time(last) - time(first)
  const nearest = (pool: Frame[], target: number): Frame =>
    pool.reduce((best, f) =>
      Math.abs(time(f) - target) < Math.abs(time(best) - target) ? f : best,
    )

  const chosen = new Set<Frame>([first, last])
  const others = frames.filter((f) => !f.focused)
  if (others.length > 0 && !others.some((f) => chosen.has(f))) {
    chosen.add(nearest(others, time(first) + span / 2))
  }
  const slots = max - chosen.size
  for (let i = 1; i <= slots; i++) {
    const target = time(first) + (span * i) / (slots + 1)
    const free = frames.filter((f) => !chosen.has(f))
    const focused = free.filter((f) => f.focused)
    chosen.add(nearest(focused.length > 0 ? focused : free, target))
  }
  return frames.filter((f) => chosen.has(f))
}
