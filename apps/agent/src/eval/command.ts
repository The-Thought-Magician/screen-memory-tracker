import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { EvalVariant } from '@smt/db'
import { answerQuestion, memoryServer } from '../answer.ts'
import { askBaseline } from '../baseline.ts'
import { createClaude } from '../claude.ts'
import type { Cli } from '../cli.ts'
import { dataDirOf } from '../env.ts'
import { openStore } from '../store.ts'
import { draft } from './draft.ts'
import { DEFAULT_MAX, generate } from './generate.ts'
import { formatReport, report } from './report.ts'
import { type Answerer, capFromEnv, runEval } from './run.ts'

const USAGE =
  'usage: smt eval generate [--max 150] [--days 28] | draft | run [--variant b0|full] [--limit 60] [--run id] | report [run_id]'
const DEFAULT_LIMIT = 60
const DEFAULT_DAYS = 28
const VARIANTS: readonly EvalVariant[] = ['b0', 'full']

function flag(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  return at < 0 ? undefined : args[at + 1]
}

function count(raw: string | undefined, fallback: number): number | null {
  if (raw === undefined) return fallback
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : null
}

function variantsOf(raw: string | undefined): EvalVariant[] | null {
  if (raw === undefined) return [...VARIANTS]
  const hit = VARIANTS.find((v) => v === raw)
  return hit ? [hit] : null
}

export async function evalCommand(cli: Cli, args: string[]): Promise<number> {
  const [sub, ...rest] = args
  const owner = cli.env.DATABASE_URL
  const reader = cli.env.READER_DATABASE_URL
  if (!owner) {
    cli.err('DATABASE_URL is not set')
    return 1
  }
  const writer = cli.connect(owner)
  const now = cli.now()
  if (sub === 'generate') {
    const max = count(flag(rest, '--max'), DEFAULT_MAX)
    const days = count(flag(rest, '--days'), DEFAULT_DAYS)
    if (max === null || days === null) {
      cli.err(USAGE)
      return 2
    }
    const made = await generate(writer, now, { max, days })
    cli.out(`made ${made.made} questions: ${JSON.stringify(made.types)}`)
    return 0
  }
  if (sub === 'report') {
    const summary = await report(writer, rest[0], now)
    for (const line of formatReport(summary)) cli.out(line)
    return summary.win.pass ? 0 : 1
  }
  if (sub !== 'draft' && sub !== 'run') {
    cli.err(USAGE)
    return 2
  }
  if (!reader) {
    cli.err('READER_DATABASE_URL is not set')
    return 1
  }
  const dataDir = dataDirOf(cli.env)
  const store = openStore(join(dataDir, 'agent.db'))
  const books = { store, now: cli.now, newId: randomUUID }
  const claude = createClaude({ spawn: cli.spawn, cwd: join(dataDir, 'claude'), env: cli.env })
  try {
    if (sub === 'draft') {
      const out = await draft({ ...books, claude, reader: cli.connect(reader), writer })
      cli.out(out.ok ? `drafted ${out.drafted} questions` : `draft failed: ${out.message}`)
      return out.ok ? 0 : 1
    }
    const variants = variantsOf(flag(rest, '--variant'))
    const limit = count(flag(rest, '--limit'), DEFAULT_LIMIT)
    if (variants === null || limit === null) {
      cli.err(USAGE)
      return 2
    }
    const answers = {
      ...books,
      reader: cli.connect(reader),
      spawn: cli.spawn,
      cwd: join(dataDir, 'claude'),
      env: cli.env,
      server: memoryServer(),
      dailyCap: 0,
      purpose: 'eval' as const,
    }
    const answer: Answerer = (variant, q) =>
      variant === 'b0' ? askBaseline({ ...answers, claude }, q) : answerQuestion(answers, q)
    const out = await runEval(
      { ...books, writer, answer, cap: capFromEnv(cli.env) },
      { variants, limit, runId: flag(rest, '--run') },
    )
    cli.out(
      `run ${out.run_id}: answered ${out.answered}, failed ${out.failed}, ${out.remaining} left${out.stopped ? `, stopped at the ${out.stopped}` : ''}`,
    )
    return out.stopped === 'usage' ? 1 : 0
  } finally {
    store.close()
  }
}
