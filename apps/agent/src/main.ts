import { execFile } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { neonQuery, type Query, upsertRows } from '@smt/db'
import { rebuildRecent } from '@smt/memory'
import sharp from 'sharp'
import { analyseBatch, capFromEnv } from './analyse.ts'
import { answerQuestion, memoryServer, capFromEnv as questionCap } from './answer.ts'
import { backfillDue, pendingWindows } from './backfill.ts'
import { planBatches } from './batch.ts'
import { createChange } from './change.ts'
import { createClaude, spawnProcess } from './claude.ts'
import { drain } from './drain.ts'
import { dataDirOf, withEnvFile } from './env.ts'
import { draft } from './eval/draft.ts'
import { DEFAULT_DAYS, DEFAULT_MAX, generate } from './eval/generate.ts'
import { runWeekly, WEEK_KEY, weeklyDue } from './eval/schedule.ts'
import { flush } from './flush.ts'
import { createInstaller } from './install.ts'
import { createLock, type Lock } from './lock.ts'
import { capFromEnv as nightlyCap, nightlyDue, runNightly, today } from './nightly/run.ts'
import { isPaused } from './pause.ts'
import { type Relay, startRelay } from './relay.ts'
import { prune } from './shots.ts'
import { openStore } from './store.ts'
import { runTick, startCoverage, stopCoverage, type TickDeps } from './tick.ts'
import { createDesk, createWorker, makeSpawn } from './worker.ts'

const TICK_MS = 2 * 60_000
const ANALYSE_MS = 5 * 60_000
const BACKFILL_CHECK_MS = 10 * 60_000
const FLUSH_MS = 20 * 60_000
const NIGHTLY_CHECK_MS = 30 * 60_000
const DAY_MS = 86_400_000
const env = withEnvFile(process.env, join(homedir(), '.config/smt/env'))
const dataDir = dataDirOf(env)

sharp.concurrency(1)
sharp.cache(false)
mkdirSync(dataDir, { recursive: true })

const source = await readFile(new URL('../worker/Worker.cs', import.meta.url), 'utf8')
const worker = createWorker({
  install: createInstaller({
    run: (file, args, { cwd, timeoutMs }) =>
      new Promise((resolve) => {
        execFile(file, args, { cwd, timeout: timeoutMs, maxBuffer: 1_000_000 }, (error, stdout) => {
          resolve({ code: error ? 1 : 0, stdout })
        })
      }),
    exists: (path) =>
      stat(path).then(
        () => true,
        () => false,
      ),
    mkdir: (path) => mkdir(path, { recursive: true }).then(() => undefined),
    write: (path, text) => writeFile(path, text),
    rename,
    remove: (path) => rm(path, { force: true, recursive: true }),
    list: readdir,
    source,
    hash: createHash('sha256').update(source).digest('hex').slice(0, 12),
    random: () => randomBytes(8).toString('hex'),
  }),
  spawn: makeSpawn('/mnt/c'),
  now: Date.now,
})

const deps: TickDeps = {
  desk: createDesk(worker),
  change: createChange(),
  store: openStore(join(dataDir, 'agent.db')),
  dataDir,
  paused: () => isPaused(dataDir, new Date()),
  newId: randomUUID,
}

const fail = (job: string) => (error: unknown) => {
  console.error(`${job} failed: ${error instanceof Error ? error.message : String(error)}`)
}
const analysis = createLock(fail('analysis'))
const backfilling = createLock(fail('backfill'))
const sending = createLock(fail('flush'))
const pruning = createLock(fail('prune'))
const nightlying = createLock(fail('nightly'))
const sharedDeps = {
  store: deps.store,
  dataDir,
  claude: createClaude({ spawn: spawnProcess, cwd: join(dataDir, 'claude'), env }),
  now: () => new Date(),
  newId: randomUUID,
  dailyCap: capFromEnv(env),
}
const query = env.DATABASE_URL ? neonQuery(env.DATABASE_URL) : undefined
const relay: Relay | undefined =
  query && env.REDIS_URL && env.READER_DATABASE_URL
    ? openRelay(query, env.REDIS_URL, env.READER_DATABASE_URL)
    : undefined
let lastBackfill: number | undefined
let settledDay: string | undefined
let timer: NodeJS.Timeout | undefined
let stopping = false

async function tick(): Promise<void> {
  const now = new Date()
  try {
    const row = await runTick(deps, now)
    console.error(`${row.ts} ${row.state} frames=${row.frame_ids.length}`)
  } catch (error) {
    fail('tick')(error)
  }
}

async function analyse(): Promise<void> {
  const windows = planBatches(deps.store, new Date())
  const results = await drain(windows, (w) => analyseBatch(sharedDeps, w))
  if (results.length > 0) {
    console.error(`analysis ${results.map((r) => r.status).join(' ')}`)
  }
}

async function backfill(): Promise<void> {
  const now = new Date()
  const screen = await deps.desk.state()
  if (!backfillDue(lastBackfill, now, screen)) return
  const ran = await analysis.run(async () => {
    lastBackfill = now.getTime()
    const windows = pendingWindows(deps.store, dataDir, now)
    const results = await drain(windows, (w) => analyseBatch(sharedDeps, w))
    console.error(`backfill ${results.length} of ${windows.length} windows`)
  })
  if (!ran) console.error('backfill skipped: analysis is running')
}

async function nightly(): Promise<void> {
  if (!query) return
  const day = today(new Date())
  if (settledDay === day) return
  if (!nightlyDue(new Date(), await deps.desk.state())) return
  await sending.run(send)
  const nightlyDeps = {
    q: query,
    claude: sharedDeps.claude,
    newId: randomUUID,
    dailyCap: nightlyCap(env),
  }
  const ran = await analysis.run(async () => {
    const result = await runNightly(nightlyDeps, new Date())
    if (result.clean) settledDay = day
    console.error(
      `nightly ${result.calls} calls${result.stopped ? `, stopped: ${result.stopped}` : ''}${result.done.length > 0 ? `: ${result.done.join(', ')}` : ''}`,
    )
  })
  if (!ran) console.error('nightly skipped: analysis is running')
}

async function evalWeekly(): Promise<void> {
  if (!query || !env.READER_DATABASE_URL) return
  const now = new Date()
  const state = {
    doneWeek: deps.store.get(WEEK_KEY),
    nightlySettled: settledDay === today(now),
    screen: await deps.desk.state(),
  }
  if (!weeklyDue(now, state)) return
  const reader = neonQuery(env.READER_DATABASE_URL)
  const steps = {
    generate: () => generate(query, now, { max: DEFAULT_MAX, days: DEFAULT_DAYS }),
    draft: () => draft({ ...sharedDeps, reader, writer: query }),
  }
  const ran = await analysis.run(async () => console.error(await runWeekly(deps.store, steps, now)))
  if (!ran) console.error('weekly eval skipped: analysis is running')
}

async function send(): Promise<void> {
  if (!query) return
  const result = await flush(deps.store, query)
  if (result.error) console.error(`flush stopped: ${result.error}`)
  else if (result.sent > 0) console.error(`flush sent ${result.sent} rows`)
  if (result.error || result.sent === 0) return
  await rebuildRecent(query, new Date())
}

async function clean(): Promise<void> {
  const removed = await prune(dataDir, new Date())
  if (removed > 0) console.error(`prune removed ${removed} day folders`)
}

function every(ms: number, lock: Lock, task: () => Promise<void>): void {
  setInterval(() => void lock.run(task), ms)
}

function schedule(): void {
  timer = setTimeout(
    async () => {
      await tick()
      schedule()
    },
    TICK_MS - (Date.now() % TICK_MS),
  )
}

function openRelay(owner: Query, url: string, readerUrl: string): Relay {
  const answerDeps = {
    spawn: spawnProcess,
    cwd: join(dataDir, 'claude-answer'),
    env,
    reader: neonQuery(readerUrl),
    store: deps.store,
    server: memoryServer(),
    now: () => new Date(),
    newId: randomUUID,
    dailyCap: questionCap(env),
  }
  return startRelay({
    url,
    dataDir,
    frame: (id) => deps.store.frame(id),
    answer: (q, signal) => answerQuestion(answerDeps, q, signal),
    save: async (row) => {
      await upsertRows(owner, 'answers', [row])
    },
    log: (line) => console.error(line),
  })
}

async function stop(): Promise<void> {
  if (stopping) return
  stopping = true
  clearTimeout(timer)
  await relay?.stop()
  stopCoverage(deps, new Date())
  await sending.run(send)
  deps.desk.close()
  deps.store.close()
  process.exit(0)
}

process.on('SIGTERM', () => void stop())
process.on('SIGINT', () => void stop())
startCoverage(deps, new Date())
if (!query) console.error('DATABASE_URL is not set: capturing and queueing only')
if (!relay) console.error('REDIS_URL or READER_DATABASE_URL is not set: no answers or thumbnails')
await tick()
schedule()
every(ANALYSE_MS, analysis, analyse)
every(BACKFILL_CHECK_MS, backfilling, backfill)
every(FLUSH_MS, sending, send)
every(NIGHTLY_CHECK_MS, nightlying, async () => {
  await nightly()
  await evalWeekly()
})
every(DAY_MS, pruning, clean)
void pruning.run(clean)
