import { type NightlyDeps, openRun, type Run, type Stop } from './ask.ts'
import { digest } from './digest.ts'
import { closedDays } from './due.ts'
import { facts } from './facts.ts'
import { projects } from './projects.ts'
import { promises } from './promises.ts'
import { titles } from './titles.ts'
import { weekly } from './weekly.ts'

export { capFromEnv, type NightlyDeps } from './ask.ts'
export { nightlyDue, today } from './due.ts'

export type Result = { calls: number; done: string[]; stopped: Stop | null; clean: boolean }

const PIECES: readonly ((run: Run, day: string) => Promise<Stop | null>)[] = [
  titles,
  promises,
  facts,
  projects,
  digest,
]

// Fills every missing piece for the closed logical days of the last week, newest day first,
// then the weekly digest. Each piece checks its own marker, so a repeat run does nothing.
export async function runNightly(deps: NightlyDeps, now: Date): Promise<Result> {
  const run = await openRun(deps, now)
  const start = run.left
  const finish = (stopped: Stop | null): Result => ({
    calls: start - run.left,
    done: run.done,
    stopped,
    clean: stopped === null && run.failed === 0,
  })
  for (const day of closedDays(now)) {
    const exists = await deps.q('SELECT 1 FROM days WHERE id = $1', [day])
    if (exists.length === 0) continue
    for (const piece of PIECES) {
      const stop = await piece(run, day)
      if (stop) return finish(stop)
    }
  }
  return finish(await weekly(run))
}
