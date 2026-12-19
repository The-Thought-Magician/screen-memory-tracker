import {
  type CallLedger,
  dayBounds,
  type EvalQuestion,
  type EvalResult,
  type EvalVariant,
  logicalDay,
  type Query,
  upsertRows,
} from '@smt/db'
import type { Asked, Books, Outcome } from '../answer.ts'
import { bodyOf } from '../cite.ts'
import { LIMIT_TEXT } from '../claude.ts'
import { IST_MIN } from '../mcp/timespec.ts'
import { grade } from './grade.ts'

export const DEFAULT_CAP = 60
const EXPAND_MAX = 8

export type Answerer = (variant: EvalVariant, q: Asked) => Promise<Outcome>

export type RunDeps = Books & { writer: Query; answer: Answerer; cap: number }
export type RunOptions = { variants: EvalVariant[]; limit: number; runId: string | undefined }

export type RunReport = {
  run_id: string
  answered: number
  failed: number
  remaining: number
  stopped: 'cap' | 'limit' | 'usage' | null
}

export function capFromEnv(env: NodeJS.ProcessEnv): number {
  const cap = Number(env.SMT_EVAL_CAP)
  return Number.isInteger(cap) && cap > 0 ? cap : DEFAULT_CAP
}

function usedTonight(deps: RunDeps): number {
  const today = dayBounds(logicalDay(deps.now().toISOString(), IST_MIN), IST_MIN)
  return deps.store
    .logged<CallLedger>('call_ledger', 'ts', today.from, today.to)
    .filter((row) => row.purpose === 'eval').length
}

async function accepted(writer: Query): Promise<EvalQuestion[]> {
  const rows = await writer(
    `SELECT id, text, type, asked_at, gold, gold_kind, source, status, created_at
     FROM eval_questions WHERE status = 'accepted' ORDER BY asked_at, id`,
  )
  return rows.map((r) => ({
    ...r,
    asked_at: new Date(r.asked_at as Date | string).toISOString(),
    created_at: new Date(r.created_at as Date | string).toISOString(),
  })) as EvalQuestion[]
}

async function done(writer: Query, runId: string): Promise<Set<string>> {
  const rows = await writer('SELECT variant, question_id FROM eval_results WHERE run_id = $1', [
    runId,
  ])
  return new Set(rows.map((r) => `${r.variant}|${r.question_id}`))
}

// A cited card stands for its frames, and a cited episode for its captures when it has no more
// than a card's worth, so citing the level a variant searched is not marked down against gold
// written at another level, and one broad episode cannot cover the whole gold set.
export async function expand(writer: Query, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const rows = await writer(
    `SELECT unnest(capture_ids) AS id FROM episodes
       WHERE id = ANY($1::text[]) AND cardinality(capture_ids) <= ${EXPAND_MAX}
     UNION SELECT unnest(frame_ids) FROM cards WHERE id = ANY($1::text[])`,
    [ids],
  )
  return new Set([...ids, ...rows.map((r) => String(r.id))])
}

async function startRun(deps: RunDeps, options: RunOptions): Promise<string> {
  const id = options.runId ?? deps.newId()
  if (options.runId === undefined) {
    await upsertRows(deps.writer, 'eval_runs', [
      {
        id,
        started_at: deps.now().toISOString(),
        variants: options.variants,
        summary: null,
      },
    ])
  }
  return id
}

async function record(
  deps: RunDeps,
  runId: string,
  variant: EvalVariant,
  q: EvalQuestion,
  outcome: Extract<Outcome, { ok: true }>,
): Promise<void> {
  const { row } = outcome
  const graded = grade(q, {
    body: bodyOf(outcome.text),
    cited: await expand(deps.writer, row.cited_ids),
  })
  const dropped = Array.isArray(row.plan.dropped) ? row.plan.dropped.length : 0
  const result: EvalResult = {
    id: deps.newId(),
    run_id: runId,
    variant,
    question_id: q.id,
    answer_text: outcome.text,
    cited_ids: row.cited_ids,
    dropped,
    input_tokens: row.input_tokens,
    output_tokens: row.output_tokens,
    turns: row.tool_calls.length + 1,
    latency_ms: row.latency_ms,
    score: graded?.score ?? null,
    correct: graded?.correct ?? null,
    grader: graded ? 'code' : 'none',
    created_at: deps.now().toISOString(),
  }
  await upsertRows(deps.writer, 'eval_results', [result])
}

async function recordFailure(
  deps: RunDeps,
  runId: string,
  variant: EvalVariant,
  q: EvalQuestion,
  message: string,
): Promise<void> {
  const result: EvalResult = {
    id: deps.newId(),
    run_id: runId,
    variant,
    question_id: q.id,
    answer_text: message,
    cited_ids: [],
    dropped: 0,
    input_tokens: 0,
    output_tokens: 0,
    turns: 0,
    latency_ms: 0,
    score: 0,
    correct: false,
    grader: 'code',
    created_at: deps.now().toISOString(),
  }
  await upsertRows(deps.writer, 'eval_results', [result])
}

export async function runEval(deps: RunDeps, options: RunOptions): Promise<RunReport> {
  const runId = await startRun(deps, options)
  const finished = await done(deps.writer, runId)
  const todo = (await accepted(deps.writer)).flatMap((q) =>
    options.variants.filter((v) => !finished.has(`${v}|${q.id}`)).map((v) => [v, q] as const),
  )
  const left = Math.max(0, deps.cap - usedTonight(deps))
  const budget = Math.min(options.limit, left)
  const report: RunReport = { run_id: runId, answered: 0, failed: 0, remaining: 0, stopped: null }
  for (const [variant, q] of todo) {
    if (report.answered + report.failed >= budget) {
      report.stopped = budget === left ? 'cap' : 'limit'
      break
    }
    const outcome = await deps.answer(variant, { id: q.id, text: q.text, asked_at: q.asked_at })
    if (outcome.ok) {
      await record(deps, runId, variant, q, outcome)
      report.answered++
    } else {
      if (LIMIT_TEXT.test(outcome.message)) {
        report.failed++
        report.stopped = 'usage'
        break
      }
      await recordFailure(deps, runId, variant, q, outcome.message)
      report.failed++
    }
  }
  report.remaining =
    todo.length - report.answered - (report.stopped === 'usage' ? 0 : report.failed)
  return report
}
