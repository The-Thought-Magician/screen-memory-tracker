import { execFile } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { createChange } from './change.ts'
import { createInstaller } from './install.ts'
import { prune } from './shots.ts'
import { openStore } from './store.ts'
import { runTick, startCoverage, stopCoverage, type TickDeps } from './tick.ts'
import { createDesk, createWorker, makeSpawn } from './worker.ts'

const TICK_MS = 2 * 60_000
const dataDir = process.env.SMT_DATA_DIR ?? join(homedir(), '.local/share/smt')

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
  paused: () => existsSync(join(dataDir, 'paused')),
  newId: randomUUID,
}

let pruned = ''
let timer: NodeJS.Timeout | undefined

async function once(): Promise<void> {
  const now = new Date()
  try {
    const tick = await runTick(deps, now)
    console.error(`${tick.ts} ${tick.state} frames=${tick.frame_ids.length}`)
    const day = tick.ts.slice(0, 10)
    if (day !== pruned) {
      pruned = day
      await prune(dataDir, now)
    }
  } catch (error) {
    console.error('tick failed', error)
  }
}

function schedule(): void {
  timer = setTimeout(
    async () => {
      await once()
      schedule()
    },
    TICK_MS - (Date.now() % TICK_MS),
  )
}

function stop(): void {
  clearTimeout(timer)
  stopCoverage(deps, new Date())
  deps.desk.close()
  deps.store.close()
  process.exit(0)
}

process.on('SIGTERM', stop)
process.on('SIGINT', stop)
startCoverage(deps, new Date())
await once()
schedule()
