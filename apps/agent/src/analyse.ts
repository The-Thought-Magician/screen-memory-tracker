import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Batch, CallLedger, Card, Coverage, Tick } from '@smt/db'
import {
  type BatchState,
  batchKey,
  batchState,
  MAX_ATTEMPTS,
  pickFrames,
  type Window,
} from './batch.ts'
import { type Block, type ClaudeCall, type ClaudeResult, encodeShot, MODEL } from './claude.ts'
import { buildPrompt, CARD_SCHEMA, frameLabel, PROMPT_VERSION, type Shown } from './prompts/card.ts'
import type { Store } from './store.ts'
import { checkOutput } from './validate.ts'

export const QUOTA_KEY = 'quota_until'
export const PAUSE_MS = 30 * 60_000
const DAY_MS = 86_400_000
const PREVIOUS_MS = 5 * 60_000
const CALLS_PER_RUN = 2
const DEFAULT_CAP = 120

export type AnalyseDeps = {
  store: Store
  dataDir: string
  claude: ClaudeCall
  now(): Date
  newId(): string
  dailyCap: number
}

export type Outcome =
  { status: 'done' | 'failed' | 'skipped' | 'capped' } | { status: 'paused'; resume_at: string }

export function capFromEnv(env: NodeJS.ProcessEnv): number {
  const cap = Number(env.SMT_BATCH_CAP)
  return Number.isInteger(cap) && cap > 0 ? cap : DEFAULT_CAP
}

function saveState(store: Store, id: string, state: BatchState): void {
  store.set(batchKey(id), JSON.stringify(state))
}

function record(deps: AnalyseDeps, batch: Batch): void {
  const { status, attempts, error } = batch
  saveState(deps.store, batch.id, { status, attempts, error })
  deps.store.enqueue('batches', batch)
}

function callsToday(deps: AnalyseDeps): number {
  const now = deps.now().getTime()
  return deps.store
    .logged<CallLedger>(
      'call_ledger',
      'ts',
      new Date(now - DAY_MS).toISOString(),
      new Date(now + 1).toISOString(),
    )
    .filter((row) => row.purpose === 'batch').length
}

function ledger(deps: AnalyseDeps, batchId: string, result: ClaudeResult, problem: string | null) {
  const row: CallLedger = {
    id: deps.newId(),
    ts: deps.now().toISOString(),
    purpose: 'batch',
    ref_id: batchId,
    model: MODEL,
    ok: result.ok && problem === null,
    input_tokens: result.usage.input_tokens,
    output_tokens: result.usage.output_tokens,
    duration_ms: result.duration_ms,
    error: result.ok ? problem : `${result.kind}: ${result.message}`,
  }
  deps.store.enqueue('call_ledger', row)
}

async function content(deps: AnalyseDeps, prompt: string, shown: Shown[]): Promise<Block[]> {
  const blocks: Block[] = [{ type: 'text', text: prompt }]
  for (const s of shown) {
    blocks.push({ type: 'text', text: frameLabel(s) })
    blocks.push(await encodeShot(join(deps.dataDir, s.frame.path)))
  }
  return blocks
}

function pause(deps: AnalyseDeps): Outcome {
  const now = deps.now()
  const resume = new Date(now.getTime() + PAUSE_MS).toISOString()
  deps.store.set(QUOTA_KEY, resume)
  const row: Coverage = {
    id: deps.newId(),
    from_ts: now.toISOString(),
    to_ts: resume,
    kind: 'quota_paused',
  }
  deps.store.enqueue('coverage', row)
  return { status: 'paused', resume_at: resume }
}

export async function analyseBatch(deps: AnalyseDeps, window: Window): Promise<Outcome> {
  const { store } = deps
  const until = store.get(QUOTA_KEY)
  if (until && Date.parse(until) > deps.now().getTime())
    return { status: 'paused', resume_at: until }

  const known = batchState(store, window.id)
  if (known?.status === 'done' || (known?.attempts ?? 0) >= MAX_ATTEMPTS)
    return { status: 'skipped' }

  const onDisk = store
    .framesBetween(window.from_ts, window.to_ts)
    .filter((f) => existsSync(join(deps.dataDir, f.path)))
  const shown: Shown[] = pickFrames(onDisk).map((frame, i) => ({ label: `f${i + 1}`, frame }))
  if (shown.length === 0) return { status: 'skipped' }

  const fromMs = Date.parse(window.from_ts)
  const previous = store.logged<Card>(
    'cards',
    'end_ts',
    new Date(fromMs - PREVIOUS_MS).toISOString(),
    new Date(fromMs + 1).toISOString(),
  )
  const ticks = store
    .logged<Tick>('ticks', 'ts', window.from_ts, window.to_ts)
    .sort((a, b) => a.ts.localeCompare(b.ts))
  const fresh = previous.length === 0

  let batch: Batch = {
    id: window.id,
    from_ts: window.from_ts,
    to_ts: window.to_ts,
    frame_ids: shown.map((s) => s.frame.id),
    status: 'pending',
    attempts: known?.attempts ?? 0,
    error: null,
    prompt_version: PROMPT_VERSION,
    model: MODEL,
  }
  record(deps, batch)

  let feedback: string | null = null
  let failure = 'no call was made'
  for (let call = 0; call < CALLS_PER_RUN && batch.attempts < MAX_ATTEMPTS; call++) {
    if (callsToday(deps) >= deps.dailyCap) return { status: 'capped' }
    const prompt = buildPrompt({
      from_ts: window.from_ts,
      to_ts: window.to_ts,
      ticks,
      previous,
      projects: [],
      fresh,
      shown,
      feedback,
    })
    const result = await deps.claude({
      schema: CARD_SCHEMA,
      content: await content(deps, prompt, shown),
    })

    if (!result.ok && result.kind === 'rate_limit') {
      ledger(deps, batch.id, result, null)
      return pause(deps)
    }
    batch = { ...batch, attempts: batch.attempts + 1 }

    if (!result.ok) {
      ledger(deps, batch.id, result, null)
      failure = `${result.kind}: ${result.message}`
      if (result.kind !== 'schema') break
      feedback = result.message
      continue
    }

    const checked = checkOutput(result.output, {
      batch_id: batch.id,
      from_ts: window.from_ts,
      to_ts: window.to_ts,
      shown,
      fresh,
      model: MODEL,
      built_at: deps.now().toISOString(),
    })
    ledger(deps, batch.id, result, checked.retry ? checked.errors.join('; ') : null)
    if (!checked.retry) {
      for (const card of checked.cards) store.enqueue('cards', card)
      for (const capture of checked.captures) store.enqueue('captures', capture)
      record(deps, { ...batch, status: 'done', error: null })
      return { status: 'done' }
    }
    failure = `validation: ${checked.errors.join('; ')}`
    feedback = checked.errors.join('\n')
  }

  record(deps, { ...batch, status: 'failed', error: failure.slice(0, 1000) })
  return { status: 'failed' }
}
