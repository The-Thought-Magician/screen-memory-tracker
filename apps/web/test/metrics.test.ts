import { migrate, type Query } from '@smt/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { memoryDb } from '../../../packages/db/test/pg.ts'
import { dayRange, FOCUS_CATEGORIES, loadMetrics } from '../src/metrics.ts'
import { addCard, addTick, addTicksEvery2Min } from './seed.ts'

let q: Query
let close: () => Promise<void>

beforeAll(async () => {
  ;({ q, close } = await memoryDb())
  await migrate(q)

  // 2026-12-15 runs 2026-12-14T22:30Z to 2026-12-15T22:30Z; 2026-12-16 starts at 04:00 IST = 22:30Z.
  await addTicksEvery2Min(q, 'a', '2026-12-15T22:10:00Z', '2026-12-15T22:48:00Z', 'Code.exe')
  await addTick(q, 'idle1', '2026-12-15T10:00:00Z', 'idle', 'Code.exe')
  await addTick(q, 'none1', '2026-12-15T10:02:00Z', 'active', null)
  await addTick(q, 'chrome1', '2026-12-15T10:04:00Z', 'active', 'chrome.exe')
  await addCard(q, 'cA', '2026-12-15T22:20:00Z', '2026-12-15T22:40:00Z', 'Coding', 'Fix bug')
  await addCard(q, 'cB', '2026-12-15T22:40:00Z', '2026-12-15T22:50:00Z', 'Social', 'Chat')
  await addCard(q, 'cC', '2026-12-15T22:50:00Z', '2026-12-15T23:10:00Z', 'Coding', 'Fix bug')
  await addCard(q, 'cD', '2026-12-15T23:10:00Z', '2026-12-15T23:30:00Z', 'coding', 'Fix bug')

  // A full day of ticks under one card that spans three days.
  await addTicksEvery2Min(q, 'f', '2026-12-19T22:30:00Z', '2026-12-20T22:28:00Z', 'Code.exe')
  await addCard(q, 'cM', '2026-12-19T20:00:00Z', '2026-12-21T10:00:00Z', 'Coding', 'Marathon')
})
afterAll(() => close())

describe('dayRange', () => {
  it('lists inclusive days and rejects bad ranges', () => {
    expect(dayRange('2026-12-30', '2027-01-01')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01'])
    expect(() => dayRange('2026-12-02', '2026-12-01')).toThrow(RangeError)
    expect(() => dayRange('2026-13-01', '2026-13-02')).toThrow(RangeError)
    expect(() => dayRange('2026-01-01', '2026-12-31')).toThrow(/92/)
  })
})

describe('loadMetrics', () => {
  it('splits a card that crosses 04:00 IST between the two days', async () => {
    const m = await loadMetrics(q, '2026-12-15', '2026-12-16')
    const [d15, d16] = m.days
    expect(d15?.day).toBe('2026-12-15')
    expect(d16?.day).toBe('2026-12-16')
    // ticks 22:10 to 22:28 (10 ticks) plus 3 daytime ticks (idle not counted)
    expect(d15?.active_min).toBe((10 + 2) * 2)
    expect(d16?.active_min).toBe(10 * 2)
    // Coding card cA covers 22:20 to 22:40: 5 ticks before 22:30, 5 after
    expect(d15?.focus_min).toBe(5 * 2)
    expect(d16?.focus_min).toBe(5 * 2)
  })

  it('counts a context switch where category or title changes, ignoring category case', async () => {
    const m = await loadMetrics(q, '2026-12-15', '2026-12-16')
    // 2026-12-16 starts cB (after cA) and cC (after cB); cD only differs from cC by category case
    expect(m.days[0]?.switches).toBe(0)
    expect(m.days[1]?.switches).toBe(2)
    expect(m.totals.switches).toBe(2)
  })

  it('counts focus categories case-insensitively and exports the list', async () => {
    expect(FOCUS_CATEGORIES).toEqual(['Work', 'Coding', 'Writing', 'Research', 'Design'])
    const m = await loadMetrics(q, '2026-12-16', '2026-12-16')
    // cD is 'coding' but covers no ticks; cC covers 22:50 to 23:10 but ticks stop at 22:48
    expect(m.days[0]?.focus_min).toBe(10)
  })

  it('ranks apps by active ticks and skips idle ticks and null apps', async () => {
    const m = await loadMetrics(q, '2026-12-15', '2026-12-16')
    expect(m.apps).toEqual([
      { app: 'Code.exe', active_min: 20 * 2 },
      { app: 'chrome.exe', active_min: 2 },
    ])
  })

  it('never lets a day exceed 24 hours, even under a card that spans three days', async () => {
    const m = await loadMetrics(q, '2026-12-19', '2026-12-21')
    expect(m.days.map((d) => d.active_min)).toEqual([0, 1440, 0])
    expect(m.days.map((d) => d.focus_min)).toEqual([0, 1440, 0])
    for (const d of m.days) expect(d.focus_min).toBeLessThanOrEqual(24 * 60)
  })

  it('returns zero rows for days with no data', async () => {
    const m = await loadMetrics(q, '2027-01-01', '2027-01-02')
    expect(m.days).toEqual([
      { day: '2027-01-01', active_min: 0, focus_min: 0, switches: 0 },
      { day: '2027-01-02', active_min: 0, focus_min: 0, switches: 0 },
    ])
    expect(m.apps).toEqual([])
  })
})
