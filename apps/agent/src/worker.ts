import { spawn } from 'node:child_process'

const MAX_LINE = 12_000_000
const MAX_BACKOFF_MS = 5 * 60_000
const FIRST_BACKOFF_MS = 1_000

export type Child = {
  send(line: string): void
  kill(): void
}
export type On = { line(text: string): void; exit(): void }
export type Spawn = (exe: string, on: On) => Child

export type Monitor = {
  id: number
  left: number
  top: number
  width: number
  height: number
  primary: boolean
  dpi: number
}
export type Foreground = { monitor: number | null; app: string | null; title: string | null }
export type DeskState = {
  locked: boolean
  idle_sec: number
  tz_offset_min: number
  fg: Foreground | null
}
export type Grab = { locked: true } | { locked: false; width: number; height: number; jpeg: Buffer }
export type Desk = {
  monitors(): Promise<Monitor[]>
  state(): Promise<DeskState>
  capture(monitor: number): Promise<Grab>
  close(): void
}

export function lineReader(
  emit: (text: string) => void,
  tooLong: () => void,
): (chunk: Buffer) => void {
  let rest = ''
  return (chunk) => {
    rest += chunk.toString('utf8')
    for (let end = rest.indexOf('\n'); end >= 0; end = rest.indexOf('\n')) {
      emit(rest.slice(0, end).replace(/\r$/, ''))
      rest = rest.slice(end + 1)
    }
    if (rest.length > MAX_LINE) {
      rest = ''
      tooLong()
    }
  }
}

export const makeSpawn =
  (cwd: string, args: readonly string[] = []): Spawn =>
  (exe, on) => {
    const child = spawn(exe, args, { cwd, stdio: ['pipe', 'pipe', 'ignore'] })
    child.stdout.on(
      'data',
      lineReader(on.line, () => child.kill('SIGKILL')),
    )
    child.stdin.on('error', on.exit)
    child.on('error', on.exit)
    child.on('close', on.exit)
    return {
      send: (line) => void child.stdin.write(`${line}\n`),
      kill: () => void child.kill('SIGKILL'),
    }
  }

export type Worker = {
  call(request: object, timeoutMs: number): Promise<unknown>
  close(): void
}

export type WorkerDeps = {
  install(): Promise<string>
  spawn: Spawn
  now(): number
}

type Pending = { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }

export function createWorker({ install, spawn: start, now }: WorkerDeps): Worker {
  let child: Child | undefined
  let pending: Pending | undefined
  let failures = 0
  let retryAt = 0
  let tail: Promise<unknown> = Promise.resolve()

  function failed(): void {
    failures += 1
    retryAt = now() + Math.min(FIRST_BACKOFF_MS * 2 ** (failures - 1), MAX_BACKOFF_MS)
  }

  function drop(mine: Child, reason: string): void {
    if (child !== mine) return
    child = undefined
    mine.kill()
    const waiting = pending
    pending = undefined
    if (waiting) {
      clearTimeout(waiting.timer)
      waiting.reject(new Error(reason))
    }
    failed()
  }

  function reply(text: string): void {
    const waiting = pending
    if (!waiting) return
    pending = undefined
    clearTimeout(waiting.timer)
    try {
      waiting.resolve(JSON.parse(text))
    } catch {
      waiting.reject(new Error('worker sent bad JSON'))
      if (child) drop(child, 'worker sent bad JSON')
    }
  }

  async function running(): Promise<Child> {
    if (child) return child
    if (now() < retryAt) throw new Error('worker is backing off after a failure')
    try {
      const exe = await install()
      const made: Child = start(exe, {
        line: reply,
        exit: () => drop(made, 'worker exited'),
      })
      child = made
      return made
    } catch (error) {
      failed()
      throw error
    }
  }

  async function once(request: object, timeoutMs: number): Promise<unknown> {
    const current = await running()
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => drop(current, 'worker timed out'), timeoutMs)
      pending = { resolve, reject, timer }
      current.send(JSON.stringify(request))
    }).then((value) => {
      failures = 0
      return value
    })
  }

  return {
    call(request, timeoutMs) {
      const next = tail.then(() => once(request, timeoutMs))
      tail = next.catch(() => undefined)
      return next
    },
    close() {
      const old = child
      child = undefined
      old?.kill()
    },
  }
}

const CALL_MS = 20_000
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

type Fields = Record<string, unknown>

function fields(raw: unknown): Fields {
  if (typeof raw !== 'object' || raw === null) throw new Error('worker reply is not an object')
  const reply = raw as Fields
  if (reply.ok !== true) throw new Error(`worker refused: ${String(reply.code)}`)
  return reply
}

function whole(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new Error(`bad ${name}`)
  return value
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function checkJpeg(reply: Fields): Buffer {
  const { jpeg, len } = reply
  if (typeof jpeg !== 'string' || !BASE64.test(jpeg)) throw new Error('bad jpeg')
  const bytes = Buffer.from(jpeg, 'base64')
  const magic = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  if (!magic || bytes.length !== whole(len, 'len')) throw new Error('jpeg is truncated')
  return bytes
}

export function createDesk(worker: Worker): Desk {
  return {
    async monitors() {
      const { monitors } = fields(await worker.call({ op: 'monitors' }, CALL_MS))
      if (!Array.isArray(monitors)) throw new Error('bad monitors')
      return monitors.map((item: Fields) => ({
        id: whole(item.id, 'id'),
        left: whole(item.left, 'left'),
        top: whole(item.top, 'top'),
        width: whole(item.width, 'width'),
        height: whole(item.height, 'height'),
        primary: item.primary === true,
        dpi: whole(item.dpi, 'dpi'),
      }))
    },
    async state() {
      const reply = fields(await worker.call({ op: 'state' }, CALL_MS))
      const fg = reply.fg as Fields | null
      return {
        locked: reply.locked === true,
        idle_sec: whole(reply.idle_sec, 'idle_sec'),
        tz_offset_min: whole(reply.tz_offset_min, 'tz_offset_min'),
        fg: fg
          ? {
              monitor: typeof fg.monitor === 'number' ? fg.monitor : null,
              app: text(fg.app),
              title: text(fg.title),
            }
          : null,
      }
    },
    async capture(monitor) {
      const reply = fields(await worker.call({ op: 'capture', monitor, quality: 90 }, CALL_MS))
      if (reply.locked === true) return { locked: true }
      return {
        locked: false,
        width: whole(reply.width, 'width'),
        height: whole(reply.height, 'height'),
        jpeg: checkJpeg(reply),
      }
    },
    close: () => worker.close(),
  }
}
