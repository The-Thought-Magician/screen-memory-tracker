import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { CallLedger } from '@smt/db'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { memoryDb, NOW, type Seeded } from '../test/pg.ts'
import { type Step, streamOutput } from '../test/stream.ts'
import {
  type AnswerDeps,
  answerArgs,
  answerQuestion,
  capFromEnv,
  MAX_TURNS,
  toolTrace,
} from './answer.ts'
import type { Ran, Spawn } from './claude.ts'
import { TOOLS } from './mcp/server.ts'
import { openStore, type Store } from './store.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
const ASKED = {
  id: 'q1',
  text: 'What error did I see in the webhook handler last Thursday?',
  asked_at: NOW.toISOString(),
}
const SERVER = { command: '/usr/bin/node', args: ['/x/mcp/main.ts'] }

let db: Seeded
let dir = ''
let store: Store
let calls: {
  file: string
  args: string[]
  env: NodeJS.ProcessEnv
  input: string
  timeoutMs: number
}[]
let ran: Ran
let ids = 0

beforeAll(async () => {
  db = await memoryDb()
})
afterAll(() => db.close())
beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'answer-'))
  store = openStore(join(dir, 'agent.db'))
  calls = []
  ids = 0
  ran = { stdout: '', stderr: '', code: 0, timedOut: false }
})
afterEach(async () => {
  store.close()
  await rm(dir, { recursive: true, force: true })
})

const spawn: Spawn = async (file, args, opts) => {
  calls.push({ file, args, env: opts.env, input: opts.input, timeoutMs: opts.timeoutMs })
  return ran
}

function deps(over: Partial<AnswerDeps> = {}): AnswerDeps {
  return {
    spawn,
    cwd: join(dir, 'claude'),
    env: {
      ANTHROPIC_API_KEY: 'k',
      ANTHROPIC_AUTH_TOKEN: 't',
      DATABASE_URL: 'postgres://owner',
      READER_DATABASE_URL: 'postgres://reader',
      PATH: '/bin',
    },
    reader: db.q,
    store,
    server: SERVER,
    now: () => NOW,
    newId: () => `id${++ids}`,
    dailyCap: 20,
    ...over,
  }
}

const answer = (over: Record<string, unknown> = {}) => ({
  text: 'You saw ERR_CONNECTION_RESET at 10:35 IST.',
  cited: [{ id: 'f1', kind: 'capture' }],
  plan: { type: 'exact-string', time_spec: '2026-12-17/2026-12-17' },
  coverage_note: '',
  ...over,
})

const SEARCH: Step = {
  name: 'search',
  input: { q: 'webhook', from: '2026-12-17', to: '2026-12-17' },
  output: '{"results":[{"id":"f1","ts_ist":"Thu 2026-12-17 10:35 IST","active_min":34}]}',
}

const ledger = () =>
  store.logged<CallLedger>('call_ledger', 'ts', '2026-12-01T00:00:00Z', '2027-01-01T00:00:00Z')

describe('argv', () => {
  const args = answerArgs(SERVER, { READER_DATABASE_URL: 'postgres://reader' }, NOW)
  const after = (flag: string) => args[args.indexOf(flag) + 1]

  it('turns every built-in tool off and allows only the memory tools', () => {
    expect(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2)).toEqual([
      '--tools',
      '',
    ])
    expect(after('--allowedTools')).toBe(TOOLS.map((t) => `mcp__memory__${t}`).join(','))
    expect(after('--allowedTools')).not.toMatch(/Bash|Read|Write|Edit|WebFetch|WebSearch/)
    expect(args).toContain('--strict-mcp-config')
    expect(args).toContain('--no-session-persistence')
    expect(args).not.toContain('--dangerously-skip-permissions')
  })

  it('starts only our server, with the reader url and the question time', () => {
    const config = JSON.parse(after('--mcp-config') ?? '')
    expect(Object.keys(config.mcpServers)).toEqual(['memory'])
    expect(config.mcpServers.memory).toEqual({
      type: 'stdio',
      command: SERVER.command,
      args: SERVER.args,
      env: { READER_DATABASE_URL: 'postgres://reader', SMT_NOW: NOW.toISOString() },
    })
  })

  it('uses the model, turn limit, schema and a system prompt with the asked time', () => {
    expect(after('--model')).toBe('claude-sonnet-5-5')
    expect(after('--max-turns')).toBe(String(MAX_TURNS))
    expect(MAX_TURNS).toBe(8)
    expect(JSON.parse(after('--json-schema') ?? '').required).toEqual([
      'text',
      'cited',
      'plan',
      'coverage_note',
    ])
    expect(after('--append-system-prompt')).toContain('Sat 2026-12-19 15:30 IST')
    expect(after('--output-format')).toBe('stream-json')
    expect(args).toContain('--verbose')
  })

  it('keeps variadic flags from swallowing the next flag', () => {
    for (const flag of ['--tools', '--allowedTools', '--mcp-config']) {
      expect(args[args.indexOf(flag) + 2]?.startsWith('--')).toBe(true)
    }
  })
})

describe('answerQuestion', () => {
  it('runs claude without api keys or database urls, and in the cwd with a 150 s limit', async () => {
    ran.stdout = streamOutput({ steps: [SEARCH], output: answer() })
    await answerQuestion(deps(), ASKED)
    const [call] = calls
    expect(call?.file).toBe('claude')
    expect(call?.timeoutMs).toBe(150_000)
    expect(call?.env.ANTHROPIC_API_KEY).toBeUndefined()
    expect(call?.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
    expect(call?.env.DATABASE_URL).toBeUndefined()
    expect(call?.env.READER_DATABASE_URL).toBeUndefined()
    expect(call?.env.PATH).toBe('/bin')
    expect(call?.input).toContain('What error did I see')
  })

  it('returns verified citations, the plan, tool calls, tokens and latency', async () => {
    ran.stdout = streamOutput({
      steps: [SEARCH],
      output: answer(),
      usage: { input: 5000, output: 300 },
    })
    const out = await answerQuestion(deps(), ASKED)
    expect(out.ok).toBe(true)
    if (!out.ok) return
    expect(out.cited).toEqual([{ id: 'f1', kind: 'capture', ts: '2026-12-17T05:05:00.000Z' }])
    expect(out.text).toBe('You saw ERR_CONNECTION_RESET at 10:35 IST.')
    expect(out.row).toMatchObject({
      id: 'id2',
      question_id: 'q1',
      cited_ids: ['f1'],
      input_tokens: 5000,
      output_tokens: 300,
      model: 'claude-sonnet-5-5',
      prompt_version: 'answer-v1',
      plan: {
        type: 'exact-string',
        time_spec: '2026-12-17/2026-12-17',
        dropped: [],
        unverified_numbers: [],
      },
      tool_calls: [{ name: 'search', input: SEARCH.input, ok: true }],
    })
    expect(out.row.latency_ms).toBeGreaterThanOrEqual(0)
  })

  it('drops citations that do not exist or fall outside the plan range, and says so', async () => {
    ran.stdout = streamOutput({
      steps: [SEARCH],
      output: answer({
        cited: [
          { id: 'f1', kind: 'capture' },
          { id: 'f1', kind: 'capture' },
          { id: 'ghost', kind: 'episode' },
          { id: 'e0', kind: 'episode' },
        ],
      }),
    })
    const out = await answerQuestion(deps(), ASKED)
    if (!out.ok) throw new Error(out.message)
    expect(out.cited.map((c) => c.id)).toEqual(['f1'])
    expect(out.row.plan.dropped).toEqual([
      'ghost: no such row',
      'e0: outside 2026-12-17/2026-12-17',
    ])
    expect(out.text).toContain('Removed 2 citation(s) that could not be verified.')
  })

  it('corrects the kind from the database and skips the range check for an unreadable range', async () => {
    ran.stdout = streamOutput({
      steps: [SEARCH],
      output: answer({
        cited: [{ id: 'e0', kind: 'card' }],
        plan: { type: 'last-time', time_spec: 'whenever' },
      }),
    })
    const out = await answerQuestion(deps(), ASKED)
    if (!out.ok) throw new Error(out.message)
    expect(out.cited).toEqual([{ id: 'e0', kind: 'episode', ts: '2026-12-16T05:00:00.000Z' }])
  })

  it('flags numbers that no tool returned and keeps the coverage note', async () => {
    ran.stdout = streamOutput({
      steps: [SEARCH],
      output: answer({
        text: 'You were active 34 minutes, about 99 minutes in total, at 10:35 IST.',
        coverage_note: 'tracking was off 11:00 to 11:30 IST',
      }),
    })
    const out = await answerQuestion(deps(), ASKED)
    if (!out.ok) throw new Error(out.message)
    expect(out.row.plan.unverified_numbers).toEqual(['99'])
    expect(out.text).toContain('Numbers not found in the tool output: 99.')
    expect(out.text).toContain('Coverage: tracking was off 11:00 to 11:30 IST')
  })

  it('records a failed tool call', async () => {
    ran.stdout = streamOutput({
      steps: [{ name: 'sql', input: { query: 'x' }, output: 'error: nope', error: true }],
      output: answer({ cited: [] }),
    })
    const out = await answerQuestion(deps(), ASKED)
    if (!out.ok) throw new Error(out.message)
    expect(out.row.tool_calls).toEqual([{ name: 'sql', input: { query: 'x' }, ok: false }])
  })

  it('writes a question ledger row with tokens and no error', async () => {
    ran.stdout = streamOutput({ output: answer({ cited: [] }), usage: { input: 70, output: 8 } })
    await answerQuestion(deps(), ASKED)
    expect(ledger()).toMatchObject([
      {
        purpose: 'question',
        ref_id: 'q1',
        ok: true,
        input_tokens: 70,
        output_tokens: 8,
        error: null,
      },
    ])
  })

  it('refuses without calling claude once the daily cap is reached', async () => {
    ran.stdout = streamOutput({ output: answer({ cited: [] }) })
    const d = deps({ dailyCap: 2 })
    await answerQuestion(d, ASKED)
    await answerQuestion(d, ASKED)
    const out = await answerQuestion(d, ASKED)
    expect(out).toEqual({ ok: false, message: 'Daily question limit reached (2). Try tomorrow.' })
    expect(calls).toHaveLength(2)
  })

  it('does not count other purposes or older calls toward the cap', async () => {
    store.enqueue('call_ledger', { id: 'b', ts: NOW.toISOString(), purpose: 'batch' })
    store.enqueue('call_ledger', { id: 'o', ts: '2026-12-17T10:00:00Z', purpose: 'question' })
    ran.stdout = streamOutput({ output: answer({ cited: [] }) })
    expect((await answerQuestion(deps({ dailyCap: 1 }), ASKED)).ok).toBe(true)
  })

  it('logs eval answers as eval, ignores the question cap and leaves out sql', async () => {
    ran.stdout = streamOutput({ output: answer({ cited: [] }) })
    const d = deps({ dailyCap: 1, purpose: 'eval' })
    await answerQuestion(d, ASKED)
    await answerQuestion(d, ASKED)
    expect(calls).toHaveLength(2)
    expect(ledger().map((r) => r.purpose)).toEqual(['eval', 'eval'])
    const args = calls[0]?.args ?? []
    const allowed = args[args.indexOf('--allowedTools') + 1] ?? ''
    expect(allowed).not.toContain('mcp__memory__sql')
    expect(args.join(' ')).toContain('"SMT_NO_SQL":"1"')
    expect(allowed).toContain('mcp__memory__timeline')
  })

  it('reports a usage limit, a timeout and an odd answer, and logs each', async () => {
    ran.stdout = streamOutput({ isError: true, text: 'Claude usage limit reached' })
    expect(await answerQuestion(deps(), ASKED)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/usage limit/),
    })
    ran = { stdout: '', stderr: '', code: null, timedOut: true }
    expect(await answerQuestion(deps(), ASKED)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/too long/),
    })
    ran = { stdout: streamOutput({ output: { text: 5 } }), stderr: '', code: 0, timedOut: false }
    expect(await answerQuestion(deps(), ASKED)).toMatchObject({
      ok: false,
      message: expect.stringMatching(/wrong shape/),
    })
    ran = {
      stdout: streamOutput({ isError: true, text: 'boom' }),
      stderr: '',
      code: 1,
      timedOut: false,
    }
    expect(await answerQuestion(deps(), ASKED)).toMatchObject({
      ok: false,
      message: 'The answer failed: boom',
    })
    expect(ledger().map((r) => r.ok)).toEqual([false, false, false, false])
    expect(ledger()[0]?.error).toMatch(/^rate_limit/)
  })

  it('passes the abort signal to the spawn', async () => {
    let seen: AbortSignal | undefined
    const d = deps({
      spawn: async (_f, _a, opts) => {
        seen = opts.signal
        return {
          stdout: streamOutput({ output: answer({ cited: [] }) }),
          stderr: '',
          code: 0,
          timedOut: false,
        }
      },
    })
    const controller = new AbortController()
    await answerQuestion(d, ASKED, controller.signal)
    expect(seen).toBe(controller.signal)
  })
})

describe('toolTrace', () => {
  it('reads memory tool calls and their outputs, and ignores everything else', () => {
    const stdout = `${streamOutput({ steps: [SEARCH, { name: 'get', input: { id: 'f1' }, output: 'plain' }] })}not json\n{broken\n{"type":"user"}\n`
    const trace = toolTrace(stdout)
    expect(trace.calls.map((c) => c.name)).toEqual(['search', 'get'])
    expect(trace.outputs).toEqual([SEARCH.output, 'plain'])
  })

  it('reads a string tool result', () => {
    const stdout = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'mcp__memory__get', input: {} }] } })}\n${JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'hello' }] } })}\n`
    expect(toolTrace(stdout).outputs).toEqual(['hello'])
  })
})

describe('capFromEnv', () => {
  it('defaults to 20 and accepts a whole number', () => {
    expect(capFromEnv({})).toBe(20)
    expect(capFromEnv({ SMT_QUESTION_CAP: '5' })).toBe(5)
    expect(capFromEnv({ SMT_QUESTION_CAP: '0' })).toBe(20)
    expect(capFromEnv({ SMT_QUESTION_CAP: 'x' })).toBe(20)
  })
})
