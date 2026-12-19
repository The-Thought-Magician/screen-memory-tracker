import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Answer, Frame } from '@smt/db'
import { type Link, MAX_THUMB_BYTES, type Question } from '@smt/relay'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Outcome } from './answer.ts'
import { type RelayDeps, startRelay } from './relay.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
const Q1: Question = { kind: 'question', id: 'q1', text: 'one', asked_at: '2026-12-19T10:00:00Z' }
const Q2: Question = { kind: 'question', id: 'q2', text: 'two', asked_at: '2026-12-19T10:00:01Z' }

type Waiter = { resolve(item: [string, string] | null): void; reject(error: Error): void }

function fakeRedis() {
  const queue: string[] = []
  const sets: { key: string; value: string; ttl: number }[] = []
  const logs: string[] = []
  const links: { disconnected: boolean }[] = []
  const failures: Error[] = []
  const changed: (() => void)[] = []
  let waiter: Waiter | null = null
  const notify = () => {
    for (const f of changed.splice(0)) f()
  }
  const open = (): Link => {
    const state = { disconnected: false }
    links.push(state)
    return {
      async lpush(_key, value) {
        queue.unshift(value)
        return queue.length
      },
      async brpop() {
        const failure = failures.shift()
        if (failure) throw failure
        const item = queue.pop()
        if (item !== undefined) return ['smt:q', item]
        return new Promise<[string, string] | null>((resolve, reject) => {
          waiter = { resolve, reject }
        })
      },
      async set(key, value, _mode, ttl) {
        sets.push({ key, value, ttl })
        notify()
        return 'OK'
      },
      async get() {
        return null
      },
      disconnect() {
        state.disconnected = true
        waiter?.reject(new Error('Connection is closed.'))
        waiter = null
      },
    }
  }
  const redis = {
    open,
    sets,
    logs,
    links,
    failures,
    push(job: object) {
      const raw = JSON.stringify(job)
      if (waiter) {
        waiter.resolve(['smt:q', raw])
        waiter = null
      } else queue.unshift(raw)
    },
    pushRaw(raw: string) {
      if (waiter) {
        waiter.resolve(['smt:q', raw])
        waiter = null
      } else queue.unshift(raw)
    },
    until(done: () => boolean): Promise<void> {
      return new Promise((resolve) => {
        const check = () => (done() ? resolve() : changed.push(check))
        check()
      })
    },
    answers(id: string) {
      return sets
        .filter((s) => s.key === `smt:a:${id}`)
        .map(
          (s) =>
            JSON.parse(s.value) as {
              status: string
              text: string
              cited: unknown[]
              error: string | null
            },
        )
    },
  }
  return { ...redis, notify }
}

let dir = ''
let redis: ReturnType<typeof fakeRedis>
let saved: Answer[]

beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'relay-'))
  redis = fakeRedis()
  saved = []
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const row = (id: string): Answer => ({
  id: `a-${id}`,
  question_id: id,
  answered_at: '2026-12-19T10:00:05Z',
  text: 'done',
  plan: {},
  tool_calls: [],
  cited_ids: [],
  input_tokens: 1,
  output_tokens: 1,
  latency_ms: 1,
  rating: null,
  model: 'm',
  prompt_version: 'p',
})

const good = (q: Question): Outcome => ({
  ok: true,
  text: `answer ${q.id}`,
  cited: [{ id: 'e1', kind: 'episode', ts: '2026-12-17T05:00:00.000Z' }],
  row: row(q.id),
})

function start(over: Partial<RelayDeps> = {}) {
  return startRelay({
    url: 'redis://fake',
    dataDir: dir,
    open: redis.open,
    frame: () => undefined,
    answer: async (q) => good(q),
    save: async (r) => {
      saved.push(r)
    },
    log: (line) => {
      redis.logs.push(line)
      redis.notify()
    },
    pause: async () => undefined,
    ...over,
  })
}

describe('heartbeat', () => {
  it('beats right away with a 90 s key', async () => {
    const relay = start()
    await redis.until(() => redis.sets.some((s) => s.key === 'smt:alive'))
    expect(redis.sets.find((s) => s.key === 'smt:alive')?.ttl).toBe(90)
    await relay.stop()
  })

  it('opens two connections and closes both on stop', async () => {
    const relay = start()
    await redis.until(() => redis.sets.length > 0)
    await relay.stop()
    expect(redis.links.map((l) => l.disconnected)).toEqual([true, true])
  })
})

describe('questions', () => {
  it('shows working, then done with the cited rows, after saving the answer', async () => {
    const relay = start()
    redis.push(Q1)
    await redis.until(() => redis.answers('q1').length === 2)
    expect(redis.answers('q1')).toEqual([
      { status: 'working', text: '', cited: [], error: null },
      {
        status: 'done',
        text: 'answer q1',
        cited: [{ id: 'e1', kind: 'episode', ts: '2026-12-17T05:00:00.000Z' }],
        error: null,
      },
    ])
    expect(saved.map((r) => r.question_id)).toEqual(['q1'])
    expect(redis.sets.find((s) => s.key === 'smt:a:q1')?.ttl).toBe(3600)
    await relay.stop()
  })

  it('reports an error and stores nothing when the answerer fails', async () => {
    const relay = start({ answer: async () => ({ ok: false, message: 'too long' }) })
    redis.push(Q1)
    await redis.until(() => redis.answers('q1').length === 2)
    expect(redis.answers('q1')[1]).toEqual({
      status: 'error',
      text: '',
      cited: [],
      error: 'too long',
    })
    expect(saved).toEqual([])
    await relay.stop()
  })

  it('turns a throwing answerer into an error answer', async () => {
    const relay = start({
      answer: async () => {
        throw new Error('spawn failed')
      },
    })
    redis.push(Q1)
    await redis.until(() => redis.answers('q1').length === 2)
    expect(redis.answers('q1')[1]?.error).toBe('The answer failed: spawn failed')
    await relay.stop()
  })

  it('still shows the answer when Neon refuses the row, and logs it', async () => {
    const relay = start({
      save: async () => {
        throw new Error('neon down')
      },
    })
    redis.push(Q1)
    await redis.until(() => redis.answers('q1').length === 2)
    expect(redis.answers('q1')[1]?.status).toBe('done')
    expect(redis.logs.join('\n')).toContain('answer q1 not stored in Neon: neon down')
    await relay.stop()
  })

  it('answers one question at a time, in order, while still serving thumbnails', async () => {
    const order: string[] = []
    const release: (() => void)[] = []
    const started: (() => void)[] = []
    const relay = start({
      answer: (q) =>
        new Promise<Outcome>((resolve) => {
          order.push(`start ${q.id}`)
          for (const f of started.splice(0)) f()
          release.push(() => {
            order.push(`end ${q.id}`)
            resolve(good(q))
          })
        }),
      frame: () => undefined,
    })
    const firstStarted = new Promise<void>((r) => started.push(r))
    redis.push(Q1)
    redis.push(Q2)
    await firstStarted
    redis.push({ kind: 'thumb', frame_id: 'gone' })
    await redis.until(() => redis.logs.some((l) => l.includes('thumb gone')))
    expect(order).toEqual(['start q1'])
    expect(redis.answers('q2')).toEqual([])
    const secondStarted = new Promise<void>((r) => started.push(r))
    release.shift()?.()
    await secondStarted
    expect(order).toEqual(['start q1', 'end q1', 'start q2'])
    release.shift()?.()
    await redis.until(() => redis.answers('q2').length === 2)
    expect(order).toEqual(['start q1', 'end q1', 'start q2', 'end q2'])
    await relay.stop()
  })

  it('aborts the running answer on stop', async () => {
    let signal: AbortSignal | undefined
    let begun: () => void = () => undefined
    const running = new Promise<void>((r) => {
      begun = r
    })
    const relay = start({
      answer: (_q, s) =>
        new Promise<Outcome>((resolve) => {
          signal = s
          begun()
          s.addEventListener('abort', () => resolve({ ok: false, message: 'stopped' }))
        }),
    })
    redis.push(Q1)
    await running
    await relay.stop()
    expect(signal?.aborted).toBe(true)
    expect(redis.answers('q1').at(-1)?.error).toBe('stopped')
    expect(redis.links.every((l) => l.disconnected)).toBe(true)
  })
})

describe('thumbnails', () => {
  const frame: Frame = {
    id: 'fr1',
    tick_id: 't',
    ts: '2026-12-17T05:00:00Z',
    monitor: 1,
    focused: true,
    width: 1600,
    height: 1200,
    path: 'shots/2026/12/17/050000-m1.webp',
    sha1: 'x',
  }

  async function shot(): Promise<void> {
    await mkdir(join(dir, 'shots/2026/12/17'), { recursive: true })
    const raw = randomBytes(1600 * 1200 * 3)
    const webp = await sharp(raw, { raw: { width: 1600, height: 1200, channels: 3 } })
      .webp({ quality: 90 })
      .toBuffer()
    await writeFile(join(dir, frame.path), webp)
  }

  it('re-encodes the stored WebP as a JPEG under 400 KB and stores it for 120 s', async () => {
    await shot()
    const relay = start({ frame: (id) => (id === 'fr1' ? frame : undefined) })
    redis.push({ kind: 'thumb', frame_id: 'fr1' })
    await redis.until(() => redis.sets.some((s) => s.key === 'smt:t:fr1'))
    const set = redis.sets.find((s) => s.key === 'smt:t:fr1')
    const jpeg = Buffer.from(set?.value ?? '', 'base64')
    expect(jpeg.subarray(0, 2).toString('hex')).toBe('ffd8')
    expect(jpeg.length).toBeLessThanOrEqual(MAX_THUMB_BYTES)
    expect(set?.ttl).toBe(120)
    await relay.stop()
  })

  it('logs and carries on when the frame or its file is missing', async () => {
    const relay = start({ frame: (id) => (id === 'fr1' ? frame : undefined) })
    redis.push({ kind: 'thumb', frame_id: 'nope' })
    redis.push({ kind: 'thumb', frame_id: 'fr1' })
    await redis.until(() => redis.logs.length === 2)
    expect(redis.logs[0]).toBe('thumb nope: unknown frame')
    expect(redis.logs[1]).toMatch(/^thumb fr1: /)
    expect(redis.sets.some((s) => s.key.startsWith('smt:t:'))).toBe(false)
    await relay.stop()
  })
})

describe('redis errors', () => {
  it('backs off 1 s, 2 s, 4 s and recovers', async () => {
    const waits: number[] = []
    redis.failures.push(new Error('reset'), new Error('reset'), new Error('reset'))
    const relay = start({
      pause: async (ms) => {
        waits.push(ms)
      },
    })
    redis.push(Q1)
    await redis.until(() => redis.answers('q1').length === 2)
    expect(waits).toEqual([1000, 2000, 4000])
    expect(redis.logs[0]).toBe('relay: reset; retrying in 1000 ms')
    await relay.stop()
  })

  it('caps the wait at 30 s', async () => {
    const waits: number[] = []
    for (let i = 0; i < 8; i++) redis.failures.push(new Error('x'))
    const relay = start({
      pause: async (ms) => {
        waits.push(ms)
      },
    })
    redis.push(Q1)
    await redis.until(() => redis.answers('q1').length === 2)
    expect(Math.max(...waits)).toBe(30_000)
    await relay.stop()
  })

  it('skips a job it cannot read and keeps going', async () => {
    const relay = start()
    redis.pushRaw('not json')
    redis.pushRaw(JSON.stringify({ kind: 'mystery' }))
    redis.push(Q1)
    await redis.until(() => redis.answers('q1').length === 2)
    expect(redis.logs[0]).toMatch(/^relay: /)
    await relay.stop()
  })
})
