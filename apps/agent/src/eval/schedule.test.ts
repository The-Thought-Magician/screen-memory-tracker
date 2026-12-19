import { describe, expect, it } from 'vitest'
import { AT_KEY, runWeekly, WEEK_KEY, weeklyDue, weekOf } from './schedule.ts'

const busy = { locked: false, idle_sec: 0 }
const idle = { locked: true, idle_sec: 0 }
// Monday 2026-12-14 06:00 IST, inside the quiet window.
const monday = new Date('2026-12-14T00:30:00Z')
const noon = new Date('2026-12-14T06:30:00Z')

describe('weeklyDue', () => {
  it('runs first thing in the week once nightly has settled', () => {
    expect(weeklyDue(monday, { doneWeek: '2026-W50', nightlySettled: true, screen: busy })).toBe(
      true,
    )
    expect(weeklyDue(monday, { doneWeek: undefined, nightlySettled: true, screen: busy })).toBe(
      true,
    )
  })

  it('waits for the nightly run of the day', () => {
    expect(weeklyDue(monday, { doneWeek: undefined, nightlySettled: false, screen: busy })).toBe(
      false,
    )
  })

  it('skips when this week is done, also after a restart', () => {
    const doneWeek = weekOf(monday)
    expect(doneWeek).toBe('2026-W51')
    expect(weeklyDue(monday, { doneWeek, nightlySettled: true, screen: busy })).toBe(false)
    const later = new Date('2026-12-18T00:30:00Z')
    expect(weeklyDue(later, { doneWeek, nightlySettled: true, screen: busy })).toBe(false)
  })

  it('stays outside the window while the screen is busy', () => {
    expect(weeklyDue(noon, { doneWeek: undefined, nightlySettled: true, screen: busy })).toBe(false)
    expect(weeklyDue(noon, { doneWeek: undefined, nightlySettled: true, screen: idle })).toBe(true)
  })

  it('opens the next week on Monday', () => {
    const next = new Date('2026-12-21T00:30:00Z')
    expect(weeklyDue(next, { doneWeek: '2026-W51', nightlySettled: true, screen: busy })).toBe(true)
  })
})

describe('runWeekly', () => {
  const steps = (ok: boolean) => ({
    generate: async () => ({ made: 4 }),
    draft: async () =>
      ok ? { ok: true as const, drafted: 3 } : { ok: false as const, message: 'x' },
  })

  it('marks the week after both steps work', async () => {
    const kv = new Map<string, string | null>()
    const store = {
      get: (k: string) => kv.get(k) ?? undefined,
      set: (k: string, v: string | null) => void kv.set(k, v),
    }
    expect(await runWeekly(store, steps(true), monday)).toBe('weekly eval: made 4, drafted 3')
    expect(kv.get(WEEK_KEY)).toBe('2026-W51')
    expect(kv.get(AT_KEY)).toBe(monday.toISOString())
  })

  it('leaves the week open when the draft fails, and closes it after 3 failed tries', async () => {
    const kv = new Map<string, string | null>()
    const store = {
      get: (k: string) => kv.get(k) ?? undefined,
      set: (k: string, v: string | null) => void kv.set(k, v),
    }
    expect(await runWeekly(store, steps(false), monday)).toContain('draft failed (try 1 of 3): x')
    expect(kv.get(WEEK_KEY)).toBeUndefined()
    await runWeekly(store, steps(false), monday)
    expect(kv.get(WEEK_KEY)).toBeUndefined()
    await runWeekly(store, steps(false), monday)
    expect(kv.get(WEEK_KEY)).toBe('2026-W51')
    expect(kv.get(AT_KEY)).toBeUndefined()
  })
})
