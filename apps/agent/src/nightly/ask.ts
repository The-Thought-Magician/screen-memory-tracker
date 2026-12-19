import type { CallPurpose, Query } from '@smt/db'
import { upsertRows } from '@smt/db'
import { type ClaudeCall, MODEL } from '../claude.ts'
import { MAX_INPUT_TOKENS, tokens } from './budget.ts'

export const DEFAULT_CAP = 8
const DAY_MS = 86_400_000
const MAX_FEEDBACK = 20
const MAX_FAILURES = 4

export type NightlyDeps = {
  q: Query
  claude: ClaudeCall
  newId(): string
  dailyCap: number
  force?: boolean
}

export type Stop = 'capped' | 'rate_limit'

export type Run = {
  deps: NightlyDeps
  now: Date
  left: number
  failed: number
  done: string[]
}

export type Verdict<T> = { good: T[]; problems: string[] }
export type Asked<T> = { good: T[]; problems: string[]; stop: Stop | null }

export function capFromEnv(env: NodeJS.ProcessEnv): number {
  const cap = Number(env.SMT_NIGHTLY_CAP)
  return Number.isInteger(cap) && cap > 0 ? cap : DEFAULT_CAP
}

export async function openRun(deps: NightlyDeps, now: Date): Promise<Run> {
  const since = new Date(now.getTime() - DAY_MS).toISOString()
  const rows = await deps.q(
    `SELECT count(*)::int AS n FROM call_ledger WHERE purpose IN ('nightly', 'weekly') AND ts > $1`,
    [since],
  )
  const used = Number(rows[0]?.n ?? 0)
  return { deps, now, left: Math.max(0, deps.dailyCap - used), failed: 0, done: [] }
}

async function failures(run: Run, ref: string): Promise<number> {
  const since = new Date(run.now.getTime() - DAY_MS).toISOString()
  const rows = await run.deps.q(
    `SELECT count(*)::int AS n FROM call_ledger WHERE ref_id = $1 AND NOT ok AND ts > $2`,
    [ref, since],
  )
  return Number(rows[0]?.n ?? 0)
}

export async function marked(run: Run, ref: string): Promise<boolean> {
  const rows = await run.deps.q(
    `SELECT 1 FROM call_ledger WHERE purpose IN ('nightly', 'weekly') AND ok AND ref_id = $1 LIMIT 1`,
    [ref],
  )
  return rows.length > 0
}

function feedbackText(problems: readonly string[]): string {
  const lines = problems.slice(0, MAX_FEEDBACK).map((p) => `- ${p.slice(0, 200)}`)
  return `\n\nYour previous answer had these problems. Fix them and answer again in full:\n${lines.join('\n')}`
}

// One call plus at most one retry that appends the problems code found. A call whose answer is
// accepted (or has at least one good row) leaves an ok ledger row under `ref`, which marks the piece done.
export async function ask<T>(
  run: Run,
  req: {
    purpose: Extract<CallPurpose, 'nightly' | 'weekly'>
    ref: string
    schema: object
    prompt: string
    check(output: unknown): Verdict<T>
  },
): Promise<Asked<T>> {
  const good: T[] = []
  let problems: string[] = []
  if ((await failures(run, req.ref)) >= MAX_FAILURES) {
    return { good, problems: ['gave up on this piece after repeated failures today'], stop: null }
  }
  for (let attempt = 0; ; attempt++) {
    const text = attempt === 0 ? req.prompt : req.prompt + feedbackText(problems)
    if (tokens(text) > MAX_INPUT_TOKENS) {
      run.failed++
      return { good, problems: ['input is over the token budget'], stop: null }
    }
    if (run.left <= 0) return { good, problems, stop: 'capped' }
    run.left--
    const result = await run.deps.claude({
      schema: req.schema,
      content: [{ type: 'text', text }],
    })
    const row = {
      id: run.deps.newId(),
      ts: run.now.toISOString(),
      purpose: req.purpose,
      ref_id: req.ref,
      model: MODEL,
      input_tokens: result.usage.input_tokens,
      output_tokens: result.usage.output_tokens,
      duration_ms: result.duration_ms,
    }
    if (!result.ok) {
      await upsertRows(run.deps.q, 'call_ledger', [
        { ...row, ok: false, error: `${result.kind}: ${result.message}` },
      ])
      if (result.kind === 'rate_limit') return { good, problems, stop: 'rate_limit' }
      problems = [result.message]
      if (result.kind === 'schema' && attempt === 0) continue
      run.failed++
      return { good, problems, stop: null }
    }
    const verdict = req.check(result.output)
    good.push(...verdict.good)
    problems = verdict.problems
    const final = problems.length === 0 || attempt === 1
    const accepted = final && (problems.length === 0 || good.length > 0)
    await upsertRows(run.deps.q, 'call_ledger', [
      {
        ...row,
        ok: accepted,
        error: problems.length > 0 ? problems.join('; ').slice(0, 1000) : null,
      },
    ])
    if (problems.length === 0) return { good, problems, stop: null }
    if (final) {
      if (!accepted) run.failed++
      return { good, problems, stop: null }
    }
  }
}
