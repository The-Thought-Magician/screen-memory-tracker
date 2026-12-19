import { Redis } from 'ioredis'

export type Store = {
  lpush(key: string, value: string): Promise<number>
  brpop(key: string, timeoutSec: number): Promise<[string, string] | null>
  set(key: string, value: string, mode: 'EX', seconds: number): Promise<unknown>
  get(key: string): Promise<string | null>
}

export type Link = Store & { disconnect(): void }

export type Question = { kind: 'question'; id: string; text: string; asked_at: string }
export type ThumbRequest = { kind: 'thumb'; frame_id: string }
export type Job = Question | ThumbRequest

export type AnswerStatus = 'working' | 'done' | 'error'
export type Cited = { id: string; kind: string; ts: string }
export type Answer = {
  status: AnswerStatus
  text: string
  cited: Cited[]
  error: string | null
}

export const MAX_THUMB_BYTES = 400 * 1024

const QUEUE = 'smt:q'
const ALIVE = 'smt:alive'
const ANSWER_TTL_SEC = 60 * 60
const ALIVE_TTL_SEC = 90
const THUMB_TTL_SEC = 120

const answerKey = (id: string) => `smt:a:${id}`
const thumbKey = (frameId: string) => `smt:t:${frameId}`

export function openStore(url: string): Link {
  return new Redis(url, { maxRetriesPerRequest: 2 })
}

export async function pushQuestion(
  r: Store,
  q: { id: string; text: string; asked_at: string },
): Promise<void> {
  const job: Question = { kind: 'question', id: q.id, text: q.text, asked_at: q.asked_at }
  await r.lpush(QUEUE, JSON.stringify(job))
}

export async function requestThumb(r: Store, frameId: string): Promise<void> {
  const job: ThumbRequest = { kind: 'thumb', frame_id: frameId }
  await r.lpush(QUEUE, JSON.stringify(job))
}

function isString(v: unknown): v is string {
  return typeof v === 'string'
}

function parseJob(raw: string): Job | null {
  const v: unknown = JSON.parse(raw)
  if (typeof v !== 'object' || v === null) return null
  const o = v as Record<string, unknown>
  if (o.kind === 'thumb' && isString(o.frame_id)) return { kind: 'thumb', frame_id: o.frame_id }
  if (o.kind === 'question' && isString(o.id) && isString(o.text) && isString(o.asked_at)) {
    return { kind: 'question', id: o.id, text: o.text, asked_at: o.asked_at }
  }
  return null
}

export async function takeQuestion(r: Store, timeoutSec: number): Promise<Job | null> {
  const hit = await r.brpop(QUEUE, timeoutSec)
  if (hit === null) return null
  return parseJob(hit[1])
}

export async function putAnswer(r: Store, id: string, answer: Answer): Promise<void> {
  await r.set(answerKey(id), JSON.stringify(answer), 'EX', ANSWER_TTL_SEC)
}

export async function getAnswer(r: Store, id: string): Promise<Answer | null> {
  const raw = await r.get(answerKey(id))
  return raw === null ? null : (JSON.parse(raw) as Answer)
}

export async function beat(r: Store): Promise<void> {
  await r.set(ALIVE, '1', 'EX', ALIVE_TTL_SEC)
}

export async function isOnline(r: Store): Promise<boolean> {
  return (await r.get(ALIVE)) !== null
}

export async function putThumb(r: Store, frameId: string, jpegBase64: string): Promise<void> {
  const bytes = Buffer.byteLength(jpegBase64, 'base64')
  if (bytes > MAX_THUMB_BYTES) {
    throw new RangeError(`thumbnail is ${bytes} bytes, limit is ${MAX_THUMB_BYTES}`)
  }
  await r.set(thumbKey(frameId), jpegBase64, 'EX', THUMB_TTL_SEC)
}

export async function getThumb(r: Store, frameId: string): Promise<string | null> {
  return r.get(thumbKey(frameId))
}
