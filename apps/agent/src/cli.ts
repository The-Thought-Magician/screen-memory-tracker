#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  type Batch,
  type CallLedger,
  createSetupCode,
  dayBounds,
  formatLocal,
  logicalDay,
  migrate,
  neonQuery,
  type Query,
} from '@smt/db'
import { QUOTA_KEY } from './analyse.ts'
import { answerQuestion, capFromEnv, memoryServer, type Outcome } from './answer.ts'
import { askBaseline } from './baseline.ts'
import { createClaude, type Spawn, spawnProcess } from './claude.ts'
import { dataDirOf, withEnvFile } from './env.ts'
import { evalCommand } from './eval/command.ts'
import { AT_KEY } from './eval/schedule.ts'
import { flush } from './flush.ts'
import { IST_MIN } from './mcp/timespec.ts'
import { capFromEnv as nightlyCap, runNightly } from './nightly/run.ts'
import { isPaused, pauseFor, resume } from './pause.ts'
import { openStore } from './store.ts'
import { LAST } from './tick.ts'

const USAGE =
  'usage: smt pause [minutes] | resume | status | flush | migrate | setup-code | nightly [--force] | ask [--baseline] "question" | eval generate|draft|run|report'

export type Cli = {
  env: NodeJS.ProcessEnv
  now(): Date
  out(line: string): void
  err(line: string): void
  connect(url: string): Query
  spawn: Spawn
}

function status(cli: Cli): void {
  const dataDir = dataDirOf(cli.env)
  const now = cli.now()
  const store = openStore(join(dataDir, 'agent.db'))
  const lastTick = store.get(LAST)
  const quota = store.get(QUOTA_KEY)
  const weekly = store.get(AT_KEY)
  const counts = store.counts()
  const batch = store.latest<Batch>('batches')
  const today = dayBounds(logicalDay(now.toISOString(), IST_MIN), IST_MIN)
  const calls = store.logged<CallLedger>('call_ledger', 'ts', today.from, today.to)
  store.close()

  const tokens = (pick: (row: CallLedger) => number) => calls.reduce((n, row) => n + pick(row), 0)
  const quotaText = quota && Date.parse(quota) > now.getTime() ? `until ${quota}` : 'none'
  cli.out(`last tick: ${lastTick ?? 'none'}`)
  cli.out(`paused: ${isPaused(dataDir, now) ? 'yes' : 'no'}`)
  cli.out(`quota pause: ${quotaText}`)
  cli.out(`weekly eval: ${weekly ?? 'never'}`)
  cli.out(`unsent rows: ${counts.reduce((n, c) => n + c.unsent, 0)}`)
  for (const c of counts) cli.out(`  ${c.table_name}: ${c.unsent} unsent, ${c.sent} sent`)
  cli.out(
    `last batch: ${batch ? `${batch.id} ${batch.status}, attempts ${batch.attempts}` : 'none'}`,
  )
  cli.out(
    `today: ${calls.length} calls, ${tokens((r) => r.input_tokens)} tokens in, ${tokens((r) => r.output_tokens)} out`,
  )
}

function pause(cli: Cli, arg: string | undefined): number {
  const minutes = arg === undefined ? undefined : Number(arg)
  if (minutes !== undefined && !(Number.isInteger(minutes) && minutes > 0)) {
    cli.err('minutes must be a whole number above 0')
    return 2
  }
  const until = pauseFor(dataDirOf(cli.env), cli.now(), minutes)
  cli.out(until ? `paused until ${until}` : 'paused until you run smt resume')
  return 0
}

async function sendOutbox(cli: Cli): Promise<number> {
  const url = cli.env.DATABASE_URL
  if (!url) {
    cli.err('DATABASE_URL is not set')
    return 1
  }
  const store = openStore(join(dataDirOf(cli.env), 'agent.db'))
  const result = await flush(store, cli.connect(url), cli.now())
  store.close()
  cli.out(`sent ${result.sent} rows, dropped ${result.dropped} old rows`)
  if (result.error) cli.err(`flush stopped: ${result.error}`)
  return result.error ? 1 : 0
}

async function migrateDb(cli: Cli): Promise<number> {
  const url = cli.env.DATABASE_URL
  if (!url) {
    cli.err('DATABASE_URL is not set')
    return 1
  }
  const applied = await migrate(cli.connect(url))
  cli.out(applied.length > 0 ? `applied ${applied.join(', ')}` : 'nothing to apply')
  return 0
}

async function nightly(cli: Cli, args: string[]): Promise<number> {
  const url = cli.env.DATABASE_URL
  if (!url) {
    cli.err('DATABASE_URL is not set')
    return 1
  }
  const claude = createClaude({
    spawn: cli.spawn,
    cwd: join(dataDirOf(cli.env), 'claude'),
    env: cli.env,
  })
  const result = await runNightly(
    {
      q: cli.connect(url),
      claude,
      newId: randomUUID,
      dailyCap: nightlyCap(cli.env),
      force: args.includes('--force'),
    },
    cli.now(),
  )
  cli.out(`nightly: ${result.calls} calls${result.stopped ? `, stopped: ${result.stopped}` : ''}`)
  for (const line of result.done) cli.out(`  ${line}`)
  return result.clean ? 0 : 1
}

async function setupCode(cli: Cli): Promise<number> {
  const url = cli.env.DATABASE_URL
  if (!url) {
    cli.err('DATABASE_URL is not set')
    return 1
  }
  cli.out(`setup code: ${await createSetupCode(cli.connect(url))} (valid 15 minutes, one use)`)
  return 0
}

function show(cli: Cli, outcome: Outcome): number {
  if (!outcome.ok) {
    cli.err(outcome.message)
    return 1
  }
  cli.out(outcome.text)
  for (const c of outcome.cited) {
    cli.out(`  cited ${c.kind} ${c.id} ${formatLocal(c.ts, IST_MIN)}`)
  }
  const { row } = outcome
  const tools = row.tool_calls.map((t) => String(t.name)).join(', ')
  cli.out(
    `${row.latency_ms} ms, ${row.input_tokens} tokens in, ${row.output_tokens} out${tools ? `, tools: ${tools}` : ''}`,
  )
  return 0
}

async function ask(cli: Cli, args: string[]): Promise<number> {
  const baseline = args.includes('--baseline')
  const text = args
    .filter((a) => a !== '--baseline')
    .join(' ')
    .trim()
  const url = cli.env.READER_DATABASE_URL
  if (text === '') {
    cli.err(USAGE)
    return 2
  }
  if (!url) {
    cli.err('READER_DATABASE_URL is not set')
    return 1
  }
  const dataDir = dataDirOf(cli.env)
  const store = openStore(join(dataDir, 'agent.db'))
  const now = cli.now()
  const q = { id: randomUUID(), text, asked_at: now.toISOString() }
  const books = { store, now: cli.now, newId: randomUUID, reader: cli.connect(url) }
  try {
    if (baseline) {
      const claude = createClaude({ spawn: cli.spawn, cwd: join(dataDir, 'claude'), env: cli.env })
      return show(cli, await askBaseline({ ...books, claude }, q))
    }
    const deps = {
      ...books,
      spawn: cli.spawn,
      cwd: join(dataDir, 'claude'),
      env: cli.env,
      server: memoryServer(),
      dailyCap: capFromEnv(cli.env),
    }
    return show(cli, await answerQuestion(deps, q))
  } finally {
    store.close()
  }
}

export async function runCli(args: string[], cli: Cli): Promise<number> {
  const [command, arg] = args
  try {
    switch (command) {
      case 'pause':
        return pause(cli, arg)
      case 'resume':
        resume(dataDirOf(cli.env))
        cli.out('resumed')
        return 0
      case 'status':
        status(cli)
        return 0
      case 'flush':
        return await sendOutbox(cli)
      case 'migrate':
        return await migrateDb(cli)
      case 'setup-code':
        return await setupCode(cli)
      case 'nightly':
        return await nightly(cli, args.slice(1))
      case 'ask':
        return await ask(cli, args.slice(1))
      case 'eval':
        return await evalCommand(cli, args.slice(1))
      default:
        cli.err(USAGE)
        return 2
    }
  } catch (error) {
    cli.err(`smt ${command}: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

if (import.meta.main) {
  const code = await runCli(process.argv.slice(2), {
    env: withEnvFile(process.env, join(homedir(), '.config/smt/env')),
    now: () => new Date(),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    connect: neonQuery,
    spawn: spawnProcess,
  })
  process.exit(code)
}
