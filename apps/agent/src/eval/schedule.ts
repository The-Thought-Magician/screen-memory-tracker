import { isoWeekId } from '@smt/memory'
import { nightlyDue, type Screen, today } from '../nightly/due.ts'
import type { Store } from '../store.ts'

export const WEEK_KEY = 'eval_weekly_week'
export const AT_KEY = 'eval_weekly_at'

export type WeeklyState = { doneWeek: string | undefined; nightlySettled: boolean; screen: Screen }

export const weekOf = (now: Date): string => isoWeekId(today(now))

export function weeklyDue(now: Date, state: WeeklyState): boolean {
  if (state.doneWeek === weekOf(now)) return false
  return state.nightlySettled && nightlyDue(now, state.screen)
}

export type WeeklySteps = {
  generate: () => Promise<{ made: number }>
  draft: () => Promise<{ ok: true; drafted: number } | { ok: false; message: string }>
}

export async function runWeekly(
  store: Pick<Store, 'set'>,
  steps: WeeklySteps,
  now: Date,
): Promise<string> {
  const { made } = await steps.generate()
  const out = await steps.draft()
  if (!out.ok) return `weekly eval: made ${made}, draft failed: ${out.message}`
  store.set(WEEK_KEY, weekOf(now))
  store.set(AT_KEY, now.toISOString())
  return `weekly eval: made ${made}, drafted ${out.drafted}`
}
