import { spawn as spawnChild } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import sharp from 'sharp'

export const MODEL = 'claude-sonnet-5-5'
export const TIMEOUT_MS = 180_000
const MAX_WIDTH = 1456
const DROPPED_ENV = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']

export type Block =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }

export type ErrorKind = 'rate_limit' | 'schema' | 'timeout' | 'other'
export type Usage = { input_tokens: number; output_tokens: number }

export type Ran = { stdout: string; stderr: string; code: number | null; timedOut: boolean }
export type Spawn = (
  file: string,
  args: string[],
  opts: {
    cwd: string
    env: NodeJS.ProcessEnv
    input: string
    timeoutMs: number
    signal?: AbortSignal
  },
) => Promise<Ran>

export type ClaudeResult =
  | { ok: true; output: unknown; usage: Usage; duration_ms: number }
  | { ok: false; kind: ErrorKind; message: string; usage: Usage; duration_ms: number }

export type ClaudeDeps = {
  spawn: Spawn
  cwd: string
  env: NodeJS.ProcessEnv
  bin?: string
  timeoutMs?: number
}

export type ClaudeCall = (req: { schema: object; content: Block[] }) => Promise<ClaudeResult>

export function cleanEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env }
  for (const key of DROPPED_ENV) delete copy[key]
  return copy
}

// stream-json input needs stream-json output, so --output-format json (the tested flag
// set in docs/research/06) is not accepted by claude 2.1.353.
export function claudeArgs(schema: object): string[] {
  return [
    '-p',
    '--safe-mode',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--tools',
    '',
    '--model',
    MODEL,
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--json-schema',
    JSON.stringify(schema),
    '--max-turns',
    '3',
  ]
}

export function userMessage(content: Block[]): string {
  const message = { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null }
  return `${JSON.stringify(message)}\n`
}

export async function encodeShot(file: string): Promise<Block> {
  const data = await sharp(await readFile(file))
    .resize({ width: MAX_WIDTH, withoutEnlargement: true })
    .webp({ quality: 80 })
    .toBuffer()
  return {
    type: 'image',
    source: { type: 'base64', media_type: 'image/webp', data: data.toString('base64') },
  }
}

export const LIMIT_TEXT =
  /usage limit|rate.?limit|limit reached|too many requests|\b429\b|overloaded/i

type Event = {
  type?: string
  subtype?: string
  is_error?: boolean
  result?: string
  structured_output?: unknown
  usage?: {
    input_tokens?: number
    output_tokens?: number
    cache_creation_input_tokens?: number
    cache_read_input_tokens?: number
  }
}

function lastResult(stdout: string): Event | undefined {
  let found: Event | undefined
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('{')) continue
    try {
      const event = JSON.parse(line) as Event
      if (event.type === 'result') found = event
    } catch {}
  }
  return found
}

function tokens(event: Event | undefined): Usage {
  const u = event?.usage
  const input =
    (u?.input_tokens ?? 0) +
    (u?.cache_creation_input_tokens ?? 0) +
    (u?.cache_read_input_tokens ?? 0)
  return { input_tokens: input, output_tokens: u?.output_tokens ?? 0 }
}

export function parseRun(ran: Ran, duration_ms: number): ClaudeResult {
  const event = lastResult(ran.stdout)
  const usage = tokens(event)
  const fail = (kind: ErrorKind, message: string): ClaudeResult => ({
    ok: false,
    kind,
    message,
    usage,
    duration_ms,
  })
  if (ran.timedOut) return fail('timeout', 'claude did not finish in time')
  const text = `${event?.result ?? ''}\n${ran.stderr}`
  if (!event) {
    return fail(
      LIMIT_TEXT.test(text) ? 'rate_limit' : 'other',
      text.trim().slice(0, 500) || 'no result',
    )
  }
  if (event.is_error) {
    return fail(LIMIT_TEXT.test(text) ? 'rate_limit' : 'other', text.trim().slice(0, 500))
  }
  if (event.structured_output === undefined || event.structured_output === null) {
    return fail('schema', `no structured_output (${event.subtype ?? 'unknown'})`)
  }
  return { ok: true, output: event.structured_output, usage, duration_ms }
}

export function createClaude(deps: ClaudeDeps): ClaudeCall {
  return async ({ schema, content }) => {
    await mkdir(deps.cwd, { recursive: true })
    const started = Date.now()
    const ran = await deps.spawn(deps.bin ?? 'claude', claudeArgs(schema), {
      cwd: deps.cwd,
      env: cleanEnv(deps.env),
      input: userMessage(content),
      timeoutMs: deps.timeoutMs ?? TIMEOUT_MS,
    })
    return parseRun(ran, Date.now() - started)
  }
}

export const spawnProcess: Spawn = (file, args, opts) =>
  new Promise((resolve) => {
    const child = spawnChild(file, args, { cwd: opts.cwd, env: opts.env, stdio: 'pipe' })
    const pid = child.pid
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      if (pid !== undefined) process.kill(pid, 'SIGKILL')
    }, opts.timeoutMs)
    opts.signal?.addEventListener('abort', () => child.kill('SIGKILL'))
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk
    })
    const done = (code: number | null, extra = '') => {
      clearTimeout(timer)
      resolve({ stdout, stderr: stderr + extra, code, timedOut })
    }
    child.on('error', (error) => done(null, error.message))
    child.on('close', (code) => done(code))
    child.stdin.on('error', () => undefined)
    child.stdin.end(opts.input)
  })
