import { join } from 'node:path'
import type { Answer, Frame } from '@smt/db'
import {
  beat,
  type Link,
  MAX_THUMB_BYTES,
  openStore,
  putAnswer,
  putThumb,
  type Question,
  type Answer as Reply,
  takeQuestion,
} from '@smt/relay'
import type { Outcome } from './answer.ts'
import { encodeThumb } from './thumb.ts'

export const BEAT_MS = 60_000
export const POP_SEC = 50
const BACKOFF_START_MS = 1000
const BACKOFF_MAX_MS = 30_000

export type RelayDeps = {
  url: string
  dataDir: string
  open?: (url: string) => Link
  frame(id: string): Frame | undefined
  answer(q: Question, signal: AbortSignal): Promise<Outcome>
  save(row: Answer): Promise<void>
  log(line: string): void
  pause?: (ms: number) => Promise<void>
}

export type Relay = { stop(): Promise<void> }

const WORKING: Reply = { status: 'working', text: '', cited: [], error: null }
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function startRelay(deps: RelayDeps): Relay {
  const open = deps.open ?? openStore
  const pause = deps.pause ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))
  const waiting = open(deps.url)
  const sending = open(deps.url)
  const abort = new AbortController()
  const queue: Question[] = []
  const running = new Set<Promise<void>>()
  let stopping = false
  let working = false

  const track = (job: Promise<void>) => {
    running.add(job)
    void job.finally(() => running.delete(job))
  }

  async function thumb(frameId: string): Promise<void> {
    const frame = deps.frame(frameId)
    if (!frame) {
      deps.log(`thumb ${frameId}: unknown frame`)
      return
    }
    try {
      const jpeg = await encodeThumb(join(deps.dataDir, frame.path), MAX_THUMB_BYTES)
      await putThumb(sending, frameId, jpeg.toString('base64'))
    } catch (error) {
      deps.log(`thumb ${frameId}: ${message(error)}`)
    }
  }

  async function question(q: Question): Promise<void> {
    await putAnswer(sending, q.id, WORKING)
    let outcome: Outcome
    try {
      outcome = await deps.answer(q, abort.signal)
    } catch (error) {
      outcome = { ok: false, message: `The answer failed: ${message(error)}` }
    }
    if (!outcome.ok) {
      await putAnswer(sending, q.id, {
        status: 'error',
        text: '',
        cited: [],
        error: outcome.message,
      })
      return
    }
    await deps.save(outcome.row).catch((error: unknown) => {
      deps.log(`answer ${q.id} not stored in Neon: ${message(error)}`)
    })
    await putAnswer(sending, q.id, {
      status: 'done',
      text: outcome.text,
      cited: outcome.cited,
      error: null,
    })
  }

  async function drain(): Promise<void> {
    if (working) return
    working = true
    for (let next = queue.shift(); next && !stopping; next = queue.shift()) {
      await question(next).catch((error: unknown) => {
        deps.log(`question ${next.id}: ${message(error)}`)
      })
    }
    working = false
  }

  async function loop(): Promise<void> {
    let delay = BACKOFF_START_MS
    while (!stopping) {
      try {
        const job = await takeQuestion(waiting, POP_SEC)
        delay = BACKOFF_START_MS
        if (job?.kind === 'thumb') track(thumb(job.frame_id))
        if (job?.kind === 'question') {
          queue.push(job)
          track(drain())
        }
      } catch (error) {
        if (stopping) return
        deps.log(`relay: ${message(error)}; retrying in ${delay} ms`)
        await pause(delay)
        delay = Math.min(delay * 2, BACKOFF_MAX_MS)
      }
    }
  }

  const heartbeat = () =>
    beat(sending).catch((error: unknown) => deps.log(`heartbeat: ${message(error)}`))
  void heartbeat()
  const timer = setInterval(() => void heartbeat(), BEAT_MS)
  const looping = loop()

  return {
    async stop() {
      stopping = true
      clearInterval(timer)
      abort.abort()
      waiting.disconnect()
      await looping
      await Promise.all(running)
      sending.disconnect()
    },
  }
}
