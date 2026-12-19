import { describe, expect, it, vi } from 'vitest'
import {
  type Answer,
  beat,
  getAnswer,
  getThumb,
  isOnline,
  MAX_THUMB_BYTES,
  pushQuestion,
  putAnswer,
  putThumb,
  requestThumb,
  type Store,
  takeQuestion,
} from '../src/index.ts'

function fakeStore() {
  const lists = new Map<string, string[]>()
  const values = new Map<string, { value: string; ttl: number }>()
  const store: Store = {
    async lpush(key, value) {
      const list = lists.get(key) ?? []
      list.unshift(value)
      lists.set(key, list)
      return list.length
    },
    async brpop(key) {
      const item = lists.get(key)?.pop()
      return item === undefined ? null : [key, item]
    },
    async set(key, value, _mode, seconds) {
      values.set(key, { value, ttl: seconds })
      return 'OK'
    },
    async get(key) {
      return values.get(key)?.value ?? null
    },
  }
  return { store, lists, values }
}

const done: Answer = {
  status: 'done',
  text: 'You wrote the report.',
  cited: [{ id: 'c1', kind: 'card', ts: '2026-12-01T05:00:00.000Z' }],
  error: null,
}

describe('queue', () => {
  it('serves questions and thumb requests first in, first out', async () => {
    const { store, lists } = fakeStore()
    await pushQuestion(store, { id: 'q1', text: 'what?', asked_at: '2026-12-01T05:00:00.000Z' })
    await requestThumb(store, 'f1')
    expect(lists.get('smt:q')).toHaveLength(2)
    expect(await takeQuestion(store, 50)).toEqual({
      kind: 'question',
      id: 'q1',
      text: 'what?',
      asked_at: '2026-12-01T05:00:00.000Z',
    })
    expect(await takeQuestion(store, 50)).toEqual({ kind: 'thumb', frame_id: 'f1' })
  })

  it('returns null on timeout', async () => {
    expect(await takeQuestion(fakeStore().store, 1)).toBeNull()
  })

  it('returns null for a job it does not recognise', async () => {
    const { store } = fakeStore()
    await store.lpush('smt:q', JSON.stringify({ kind: 'other' }))
    await store.lpush('smt:q', '7')
    expect(await takeQuestion(store, 1)).toBeNull()
    expect(await takeQuestion(store, 1)).toBeNull()
  })
})

describe('answers', () => {
  it('stores under smt:a:<id> for an hour', async () => {
    const { store, values } = fakeStore()
    await putAnswer(store, 'q1', done)
    expect(values.get('smt:a:q1')?.ttl).toBe(3600)
    expect(await getAnswer(store, 'q1')).toEqual(done)
  })

  it('returns null when missing', async () => {
    expect(await getAnswer(fakeStore().store, 'nope')).toBeNull()
  })
})

describe('heartbeat', () => {
  it('is offline until a beat, then online with a 90 s TTL', async () => {
    const { store, values } = fakeStore()
    expect(await isOnline(store)).toBe(false)
    await beat(store)
    expect(await isOnline(store)).toBe(true)
    expect(values.get('smt:alive')?.ttl).toBe(90)
  })
})

describe('thumbnails', () => {
  it('stores with a 120 s TTL', async () => {
    const { store, values } = fakeStore()
    const jpeg = Buffer.from('jpeg bytes').toString('base64')
    await putThumb(store, 'f1', jpeg)
    expect(values.get('smt:t:f1')?.ttl).toBe(120)
    expect(await getThumb(store, 'f1')).toBe(jpeg)
    expect(await getThumb(store, 'f2')).toBeNull()
  })

  it('rejects a thumbnail over 400 KB and accepts exactly 400 KB', async () => {
    const { store } = fakeStore()
    const ok = Buffer.alloc(MAX_THUMB_BYTES).toString('base64')
    const big = Buffer.alloc(MAX_THUMB_BYTES + 1).toString('base64')
    await putThumb(store, 'f1', ok)
    await expect(putThumb(store, 'f2', big)).rejects.toThrow(RangeError)
    expect(await getThumb(store, 'f2')).toBeNull()
  })
})

describe('openStore', () => {
  it('connects to the given url with a retry cap', async () => {
    const seen: unknown[] = []
    vi.resetModules()
    vi.doMock('ioredis', () => ({
      Redis: class {
        constructor(...args: unknown[]) {
          seen.push(...args)
        }
      },
    }))
    const { openStore } = await import('../src/relay.ts')
    openStore('redis://example.invalid:6379')
    expect(seen).toEqual(['redis://example.invalid:6379', { maxRetriesPerRequest: 2 }])
    vi.doUnmock('ioredis')
  })
})
