import type { EvalGold, EvalQuestion } from '@smt/db'
import { describe, expect, it } from 'vitest'
import { abstained, daysIn, grade, minutesIn } from './grade.ts'

const ask = (g: EvalGold): EvalQuestion => ({
  id: 'q',
  text: 'q',
  type: 'count',
  asked_at: '2026-12-18T00:00:00.000Z',
  source: 'sql',
  status: 'accepted',
  created_at: '2026-12-18T00:00:00.000Z',
  ...g,
})
const given = (body: string, cited: string[] = []) => ({ body, cited: new Set(cited) })

describe('number', () => {
  const q = ask({ gold_kind: 'number', gold: { value: 20 } })

  it('accepts a number within 10 percent and refuses one outside it', () => {
    expect(grade(q, given('You had 22 meetings.'))?.correct).toBe(true)
    expect(grade(q, given('You had 18 meetings.'))?.correct).toBe(true)
    expect(grade(q, given('You had 23 meetings.'))?.correct).toBe(false)
  })

  it('ignores dates and clock times and reads number words and commas', () => {
    const three = ask({ gold_kind: 'number', gold: { value: 3 } })
    expect(
      grade(three, given('On 2026-12-17 at 10:35 IST there were three meetings.'))?.correct,
    ).toBe(true)
    expect(grade(three, given('On 2026-12-03 at 03:00 IST there were 9 meetings.'))?.correct).toBe(
      false,
    )
    const big = ask({ gold_kind: 'number', gold: { value: 1200 } })
    expect(grade(big, given('About 1,250 ticks.'))?.correct).toBe(true)
  })

  it('reads only the first number, so restating both options does not pass', () => {
    const two = ask({ gold_kind: 'number', gold: { value: 2 } })
    expect(grade(two, given('(1) "A" came before (2) "B".'))?.correct).toBe(false)
    expect(grade(two, given('2: "B" came first, before (1) "A".'))?.correct).toBe(true)
    const count = ask({ gold_kind: 'number', gold: { value: 3 } })
    expect(grade(count, given('You had 5 meetings, not 3.'))?.correct).toBe(false)
  })

  it('needs an exact zero when the gold is zero', () => {
    const zero = ask({ gold_kind: 'number', gold: { value: 0 } })
    expect(grade(zero, given('No meetings, zero.'))?.correct).toBe(true)
    expect(grade(zero, given('1 meeting.'))?.correct).toBe(false)
  })
})

describe('minutes', () => {
  const q = ask({ gold_kind: 'minutes', gold: { minutes: 134 } })

  it('reads hours and minutes in the usual spellings', () => {
    expect(minutesIn('2 h 14 min')).toEqual([134])
    expect(minutesIn('2h14m and 45 minutes, 1.5 hours')).toEqual([134, 45, 90])
    expect(minutesIn('3 months at 10:35')).toEqual([])
  })

  it('accepts a duration within 10 minutes', () => {
    expect(grade(q, given('You spent 2 h 14 min in Code.'))?.correct).toBe(true)
    expect(grade(q, given('About 140 minutes.'))?.correct).toBe(true)
    expect(grade(q, given('About 150 minutes.'))?.correct).toBe(false)
    expect(grade(q, given('Roughly two hours.'))?.correct).toBe(false)
  })
})

describe('date', () => {
  const q = ask({ gold_kind: 'date', gold: { day: '2026-12-17' } })

  it('compares the logical day', () => {
    expect(grade(q, given('Thu 2026-12-17 10:35 IST'))?.correct).toBe(true)
    expect(grade(q, given('On 2026-12-17.'))?.correct).toBe(true)
    expect(grade(q, given('On 2026-12-16.'))?.correct).toBe(false)
  })

  it('puts a time before 04:00 on the previous day', () => {
    expect(daysIn('Fri 2026-12-18 03:10 IST')).toEqual(['2026-12-17'])
    expect(daysIn('Fri 2026-12-18 04:00 IST')).toEqual(['2026-12-18'])
    expect(grade(q, given('Fri 2026-12-18 03:10 IST'))?.correct).toBe(true)
  })

  it('skips the asked day when the answer restates the asked time', () => {
    const last = ask({ gold_kind: 'date', gold: { day: '2026-12-15' } })
    const body = 'As of Fri 2026-12-18 06:30 IST, you last used Figma on Tue 2026-12-15.'
    expect(grade(last, given(body))?.correct).toBe(true)
  })

  it('fails when the answer holds no date', () => {
    expect(grade(q, given('Last Thursday.'))?.correct).toBe(false)
  })
})

describe('ids', () => {
  const q = ask({ gold_kind: 'ids', gold: { ids: ['a', 'b', 'c'], need: 2 } })

  it('scores the hits against the number needed', () => {
    expect(grade(q, given('', ['a', 'b']))).toEqual({ score: 1, correct: true })
    expect(grade(q, given('', ['a', 'x']))).toEqual({ score: 0.5, correct: false })
    expect(grade(q, given('', []))).toEqual({ score: 0, correct: false })
  })
})

describe('abstain and text', () => {
  const q = ask({ gold_kind: 'abstain', gold: {} })

  it('passes an answer that says nothing was found', () => {
    for (const body of [
      'Not found in memory.',
      'There is no record of that on screen.',
      'I could not find any use of Photoshop.',
      'You did not use Figma that day.',
    ]) {
      expect(abstained(body), body).toBe(true)
      expect(grade(q, given(body))?.correct).toBe(true)
    }
  })

  it('fails an answer that invents something', () => {
    expect(grade(q, given('You edited the logo in Photoshop for an hour.'))?.correct).toBe(false)
  })

  it('leaves text gold for the owner', () => {
    expect(grade(ask({ gold_kind: 'text', gold: { answer: 'x' } }), given('x'))).toBeNull()
  })
})
