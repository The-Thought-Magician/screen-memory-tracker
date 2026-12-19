import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { type Answer, type CallLedger, formatLocal, type Query } from '@smt/db'
import type { Cited, Question } from '@smt/relay'
import { type Checked, checkAnswer, rangeOf } from './cite.ts'
import { cleanEnv, MODEL, parseRun, type Spawn, type Usage, userMessage } from './claude.ts'
import { SERVER_NAME, TOOLS } from './mcp/server.ts'
import { IST_MIN } from './mcp/timespec.ts'
import { ANSWER_PROMPT_VERSION, ANSWER_SCHEMA, answerPrompt } from './prompts/answer.ts'
import type { Store } from './store.ts'

export const ANSWER_TIMEOUT_MS = 150_000
export const MAX_TURNS = 8
const DAY_MS = 86_400_000
const DEFAULT_CAP = 20
const PREFIX = `mcp__${SERVER_NAME}__`
const HIDDEN_ENV = ['DATABASE_URL', 'READER_DATABASE_URL']

export type McpServer = { command: string; args: string[] }

export type AnswerDeps = {
  spawn: Spawn
  cwd: string
  env: NodeJS.ProcessEnv
  reader: Query
  store: Store
  server: McpServer
  now(): Date
  newId(): string
  dailyCap: number
  purpose?: 'question' | 'eval'
  bin?: string
  timeoutMs?: number
}

export type Asked = Pick<Question, 'id' | 'text' | 'asked_at'>
export type Call = { name: string; input: unknown; ok: boolean }

export type Outcome =
  { ok: true; text: string; cited: Cited[]; row: Answer } | { ok: false; message: string }

export function memoryServer(): McpServer {
  return {
    command: process.execPath,
    args: [fileURLToPath(new URL('./mcp/main.ts', import.meta.url))],
  }
}

export function capFromEnv(env: NodeJS.ProcessEnv): number {
  const cap = Number(env.SMT_QUESTION_CAP)
  return Number.isInteger(cap) && cap > 0 ? cap : DEFAULT_CAP
}

export function answerArgs(
  server: McpServer,
  env: NodeJS.ProcessEnv,
  asked: Date,
  tools: readonly string[] = TOOLS,
): string[] {
  const config = {
    mcpServers: {
      [SERVER_NAME]: {
        type: 'stdio',
        command: server.command,
        args: server.args,
        env: {
          READER_DATABASE_URL: env.READER_DATABASE_URL ?? '',
          SMT_NOW: asked.toISOString(),
          ...(tools.includes('sql') ? {} : { SMT_NO_SQL: '1' }),
        },
      },
    },
  }
  return [
    '-p',
    '--setting-sources',
    '',
    '--disable-slash-commands',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--tools',
    '',
    '--model',
    MODEL,
    '--mcp-config',
    JSON.stringify(config),
    '--allowedTools',
    tools.map((t) => `${PREFIX}${t}`).join(','),
    '--append-system-prompt',
    answerPrompt(formatLocal(asked.toISOString(), IST_MIN)),
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--json-schema',
    JSON.stringify(ANSWER_SCHEMA),
    '--max-turns',
    String(MAX_TURNS),
  ]
}

type Block = {
  type?: string
  id?: string
  name?: string
  input?: unknown
  tool_use_id?: string
  is_error?: boolean
  text?: string
  content?: string | { text?: string }[]
}

export function toolTrace(stdout: string): { calls: Call[]; outputs: string[] } {
  const asked = new Map<string, Call>()
  const outputs: string[] = []
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('{')) continue
    let event: { type?: string; message?: { content?: Block[] } }
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    const content = event.message?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (block.type === 'tool_use' && block.id && block.name?.startsWith(PREFIX)) {
        asked.set(block.id, { name: block.name.slice(PREFIX.length), input: block.input, ok: true })
      }
      if (block.type === 'tool_result' && block.tool_use_id && asked.has(block.tool_use_id)) {
        const text =
          typeof block.content === 'string'
            ? block.content
            : (block.content ?? []).map((c) => c.text ?? '').join('')
        outputs.push(text)
        const call = asked.get(block.tool_use_id)
        if (call && block.is_error) call.ok = false
      }
    }
  }
  return { calls: [...asked.values()], outputs }
}

type Draft = {
  text: string
  cited: { id: string; kind: string }[]
  plan: { type: string; time_spec: string }
  coverage_note: string
}

function readDraft(output: unknown): Draft | null {
  const o = output as Partial<Draft> | null
  if (typeof o?.text !== 'string' || !Array.isArray(o.cited)) return null
  if (typeof o.plan?.type !== 'string' || typeof o.plan.time_spec !== 'string') return null
  return {
    text: o.text,
    cited: o.cited.filter((c) => typeof c?.id === 'string' && typeof c.kind === 'string'),
    plan: o.plan,
    coverage_note: typeof o.coverage_note === 'string' ? o.coverage_note : '',
  }
}

function calledToday(deps: AnswerDeps): number {
  const now = deps.now().getTime()
  return deps.store
    .logged<CallLedger>(
      'call_ledger',
      'ts',
      new Date(now - DAY_MS).toISOString(),
      new Date(now + 1).toISOString(),
    )
    .filter((row) => row.purpose === 'question').length
}

export type Books = Pick<AnswerDeps, 'store' | 'now' | 'newId'>

export function ledger(
  deps: Books,
  purpose: CallLedger['purpose'],
  ref: string,
  usage: Usage,
  ms: number,
  error: string | null,
) {
  const row: CallLedger = {
    id: deps.newId(),
    ts: deps.now().toISOString(),
    purpose,
    ref_id: ref,
    model: MODEL,
    ok: error === null,
    input_tokens: usage.input_tokens,
    output_tokens: usage.output_tokens,
    duration_ms: ms,
    error,
  }
  deps.store.enqueue('call_ledger', row)
}

export function storedRow(
  deps: AnswerDeps,
  q: Asked,
  draft: Draft,
  checked: Checked,
  calls: Call[],
  usage: Usage,
  ms: number,
): Answer {
  return {
    id: deps.newId(),
    question_id: q.id,
    answered_at: deps.now().toISOString(),
    text: checked.text,
    plan: {
      ...draft.plan,
      coverage_note: draft.coverage_note,
      dropped: checked.dropped,
      unverified_numbers: checked.unverified,
    },
    tool_calls: calls,
    cited_ids: checked.cited.map((c) => c.id),
    input_tokens: usage.input_tokens,
    output_tokens: usage.output_tokens,
    latency_ms: ms,
    rating: null,
    model: MODEL,
    prompt_version: ANSWER_PROMPT_VERSION,
  }
}

export async function answerQuestion(
  deps: AnswerDeps,
  q: Asked,
  signal?: AbortSignal,
): Promise<Outcome> {
  const purpose = deps.purpose ?? 'question'
  if (purpose === 'question' && calledToday(deps) >= deps.dailyCap) {
    return { ok: false, message: `Daily question limit reached (${deps.dailyCap}). Try tomorrow.` }
  }
  const asked = new Date(q.asked_at)
  await mkdir(deps.cwd, { recursive: true })
  const env: NodeJS.ProcessEnv = { ...cleanEnv(deps.env), CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1' }
  for (const key of HIDDEN_ENV) delete env[key]
  const tools = purpose === 'eval' ? TOOLS.filter((t) => t !== 'sql') : TOOLS
  const started = Date.now()
  const ran = await deps.spawn(
    deps.bin ?? 'claude',
    answerArgs(deps.server, deps.env, asked, tools),
    {
      cwd: deps.cwd,
      env,
      input: userMessage([{ type: 'text', text: `Question: ${q.text}` }]),
      timeoutMs: deps.timeoutMs ?? ANSWER_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    },
  )
  const ms = Date.now() - started
  const result = parseRun(ran, ms)
  if (!result.ok) {
    ledger(deps, purpose, q.id, result.usage, ms, `${result.kind}: ${result.message}`)
    return { ok: false, message: failureText(result.kind, result.message) }
  }
  const draft = readDraft(result.output)
  if (!draft) {
    ledger(deps, purpose, q.id, result.usage, ms, 'schema: answer did not match the schema')
    return { ok: false, message: 'The answer came back in the wrong shape. Try asking again.' }
  }
  const { calls, outputs } = toolTrace(ran.stdout)
  const checked = await checkAnswer(
    deps.reader,
    draft,
    { range: rangeOf(draft.plan.time_spec, asked), label: draft.plan.time_spec },
    [q.text, formatLocal(q.asked_at, IST_MIN), ...outputs],
  )
  ledger(deps, purpose, q.id, result.usage, ms, null)
  const row = storedRow(deps, q, draft, checked, calls, result.usage, ms)
  return { ok: true, text: checked.text, cited: checked.cited, row }
}

function failureText(kind: string, message: string): string {
  if (kind === 'timeout')
    return 'The answer took too long and was stopped. Try a narrower question.'
  if (kind === 'rate_limit') return 'The Claude usage limit is reached. Try again later.'
  return `The answer failed: ${message.slice(0, 200)}`
}
