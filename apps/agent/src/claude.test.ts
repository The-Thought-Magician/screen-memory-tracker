import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  type Block,
  claudeArgs,
  cleanEnv,
  createClaude,
  encodeShot,
  parseRun,
  type Ran,
  spawnProcess,
  userMessage,
} from './claude.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
let dir = ''

beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'claude-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const ran = (events: object[], extra: Partial<Ran> = {}): Ran => ({
  stdout: events.map((e) => JSON.stringify(e)).join('\n'),
  stderr: '',
  code: 0,
  timedOut: false,
  ...extra,
})

const good = {
  type: 'result',
  subtype: 'success',
  is_error: false,
  structured_output: { cards: [] },
  usage: {
    input_tokens: 10,
    cache_creation_input_tokens: 300,
    cache_read_input_tokens: 40,
    output_tokens: 55,
  },
}

describe('claudeArgs', () => {
  it('uses the subscription-safe flag set as separate argv items', () => {
    const args = claudeArgs({ type: 'object' })
    expect(args.slice(0, 5)).toEqual([
      '-p',
      '--safe-mode',
      '--strict-mcp-config',
      '--no-session-persistence',
      '--tools',
    ])
    expect(args[args.indexOf('--tools') + 1]).toBe('')
    expect(args[args.indexOf('--model') + 1]).toBe('claude-sonnet-5-5')
    expect(args[args.indexOf('--input-format') + 1]).toBe('stream-json')
    expect(args[args.indexOf('--output-format') + 1]).toBe('stream-json')
    expect(args).toContain('--verbose')
    expect(args[args.indexOf('--json-schema') + 1]).toBe('{"type":"object"}')
    expect(args[args.indexOf('--max-turns') + 1]).toBe('3')
  })
})

describe('cleanEnv', () => {
  it('drops the API key and auth token, keeps the rest, and leaves the input alone', () => {
    const env = { ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', PATH: '/bin' }
    expect(cleanEnv(env)).toEqual({ PATH: '/bin' })
    expect(env.ANTHROPIC_API_KEY).toBe('k')
  })
})

describe('userMessage', () => {
  it('is one JSON line holding one user message of text and image blocks', () => {
    const blocks: Block[] = [
      { type: 'text', text: 'Frame f1 · 14:07 IST · monitor 2 (focused)' },
      { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: 'AAAA' } },
    ]
    const line = userMessage(blocks)
    expect(line.endsWith('\n')).toBe(true)
    expect(line.trim().split('\n')).toHaveLength(1)
    expect(JSON.parse(line)).toEqual({
      type: 'user',
      message: { role: 'user', content: blocks },
      parent_tool_use_id: null,
    })
  })
})

describe('encodeShot', () => {
  it('re-encodes to WebP at most 1456 px wide and never enlarges', async () => {
    const wide = join(dir, 'wide.png')
    const small = join(dir, 'small.png')
    await sharp({ create: { width: 2400, height: 600, channels: 3, background: '#336' } })
      .png()
      .toFile(wide)
    await sharp({ create: { width: 400, height: 100, channels: 3, background: '#336' } })
      .png()
      .toFile(small)
    const read = async (file: string) => {
      const block = await encodeShot(file)
      if (block.type !== 'image') throw new Error('expected an image block')
      expect(block.source.media_type).toBe('image/webp')
      return sharp(Buffer.from(block.source.data, 'base64')).metadata()
    }
    expect((await read(wide)).width).toBe(1456)
    expect((await read(small)).width).toBe(400)
  })
})

describe('parseRun', () => {
  it('reads structured_output and sums the input token kinds', () => {
    const r = parseRun(ran([{ type: 'system' }, good]), 12)
    expect(r).toEqual({
      ok: true,
      output: { cards: [] },
      usage: { input_tokens: 350, output_tokens: 55 },
      duration_ms: 12,
    })
  })

  it('classifies a usage limit that reports subtype success as rate_limit', () => {
    const r = parseRun(
      ran([
        {
          type: 'result',
          subtype: 'success',
          is_error: true,
          result: 'Claude usage limit reached',
        },
      ]),
      1,
    )
    expect(r).toMatchObject({ ok: false, kind: 'rate_limit' })
  })

  it('classifies an error without limit text as other', () => {
    const r = parseRun(ran([{ type: 'result', is_error: true, result: 'Not logged in' }]), 1)
    expect(r).toMatchObject({ ok: false, kind: 'other', message: 'Not logged in' })
  })

  it('classifies a missing structured_output as schema', () => {
    const r = parseRun(
      ran([{ type: 'result', subtype: 'error_max_structured_output_retries', is_error: false }]),
      1,
    )
    expect(r).toMatchObject({ ok: false, kind: 'schema' })
  })

  it('classifies a timeout first', () => {
    expect(parseRun(ran([good], { timedOut: true }), 1)).toMatchObject({ kind: 'timeout' })
  })

  it('uses stderr when there is no result event', () => {
    expect(parseRun(ran([], { stderr: '429 Too Many Requests', code: 1 }), 1)).toMatchObject({
      kind: 'rate_limit',
    })
    expect(parseRun(ran([], { stderr: 'boom', code: 1 }), 1)).toMatchObject({ kind: 'other' })
    expect(
      parseRun({ stdout: 'not json\n{bad', stderr: '', code: 1, timedOut: false }, 1),
    ).toMatchObject({
      kind: 'other',
      message: 'no result',
    })
  })
})

describe('createClaude', () => {
  it('spawns claude with argv, a clean env, the working dir and one stream-json message', async () => {
    const calls: {
      file: string
      args: string[]
      cwd: string
      env: NodeJS.ProcessEnv
      input: string
      timeoutMs: number
    }[] = []
    const claude = createClaude({
      cwd: join(dir, 'empty'),
      env: { ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', HOME: '/h' },
      spawn: async (file, args, opts) => {
        calls.push({ file, args, ...opts })
        return ran([good])
      },
    })
    const result = await claude({
      schema: { type: 'object' },
      content: [{ type: 'text', text: 'hi' }],
    })
    expect(result.ok).toBe(true)
    const [call] = calls
    expect(call?.file).toBe('claude')
    expect(call?.args).toEqual(claudeArgs({ type: 'object' }))
    expect(call?.env).toEqual({ HOME: '/h' })
    expect(call?.cwd).toBe(join(dir, 'empty'))
    expect(call?.timeoutMs).toBe(180_000)
    expect(JSON.parse(call?.input ?? '').message.content).toEqual([{ type: 'text', text: 'hi' }])
  })
})

describe('spawnProcess', () => {
  it('feeds stdin to the child and collects stdout, stderr and the exit code', async () => {
    const script = join(dir, 'echo.mjs')
    await writeFile(
      script,
      "let s='';process.stdin.on('data',c=>s+=c).on('end',()=>{console.error('warn');console.log(JSON.stringify({type:'result',echo:s.length}));process.exit(3)})",
    )
    const out = await spawnProcess(process.execPath, [script], {
      cwd: dir,
      env: process.env,
      input: 'hello',
      timeoutMs: 20_000,
    })
    expect(out.code).toBe(3)
    expect(out.timedOut).toBe(false)
    expect(out.stderr).toContain('warn')
    expect(JSON.parse(out.stdout)).toEqual({ type: 'result', echo: 5 })
  })

  it('kills a child that outlives the timeout', async () => {
    const script = join(dir, 'hang.mjs')
    await writeFile(script, 'setInterval(() => {}, 1000)')
    const out = await spawnProcess(process.execPath, [script], {
      cwd: dir,
      env: process.env,
      input: '',
      timeoutMs: 300,
    })
    expect(out.timedOut).toBe(true)
  })

  it('reports a binary that cannot start', async () => {
    const out = await spawnProcess(join(dir, 'missing'), [], {
      cwd: dir,
      env: process.env,
      input: 'x',
      timeoutMs: 5000,
    })
    expect(out.code).toBeNull()
    expect(out.stderr).toContain('ENOENT')
  })
})
