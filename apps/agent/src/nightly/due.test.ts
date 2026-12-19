import { describe, expect, it } from 'vitest'
import { closedDays, lastWeek, nightlyDue, today } from './due.ts'

const ist = (date: string, time: string) => new Date(`${date}T${time}:00+05:30`)
const away = { locked: false, idle_sec: 0 }

describe('closedDays', () => {
  it('lists the last 7 closed logical days, newest first', () => {
    expect(closedDays(ist('2026-12-19', '15:30'))).toEqual([
      '2026-12-18',
      '2026-12-17',
      '2026-12-16',
      '2026-12-15',
      '2026-12-14',
      '2026-12-13',
      '2026-12-12',
    ])
  })

  it('treats 03:59 IST as still the previous logical day', () => {
    expect(today(ist('2026-12-19', '03:59'))).toBe('2026-12-18')
    expect(today(ist('2026-12-19', '04:00'))).toBe('2026-12-19')
  })
})

describe('nightlyDue', () => {
  it('runs between 04:30 and 09:00 IST', () => {
    expect(nightlyDue(ist('2026-12-19', '04:29'), away)).toBe(false)
    expect(nightlyDue(ist('2026-12-19', '04:30'), away)).toBe(true)
    expect(nightlyDue(ist('2026-12-19', '08:59'), away)).toBe(true)
    expect(nightlyDue(ist('2026-12-19', '09:00'), away)).toBe(false)
  })

  it('also runs when the screen is locked or idle', () => {
    const noon = ist('2026-12-19', '12:00')
    expect(nightlyDue(noon, { locked: true, idle_sec: 0 })).toBe(true)
    expect(nightlyDue(noon, { locked: false, idle_sec: 300 })).toBe(true)
    expect(nightlyDue(noon, { locked: false, idle_sec: 299 })).toBe(false)
  })
})

describe('lastWeek', () => {
  it('switches to the week that just ended at Monday 04:00 IST', () => {
    expect(lastWeek(ist('2026-12-14', '03:59'))).toEqual({ id: '2026-W49', monday: '2026-11-30' })
    expect(lastWeek(ist('2026-12-14', '04:00'))).toEqual({ id: '2026-W50', monday: '2026-12-07' })
    expect(lastWeek(ist('2026-12-20', '23:00'))).toEqual({ id: '2026-W50', monday: '2026-12-07' })
  })
})
