import { describe, expect, it } from 'vitest'
import { bound, boundsOf, findTime, isIso, resolveTime } from './timespec.ts'

const SAT = new Date('2026-12-19T10:00:00Z')
const AFTER_MIDNIGHT = new Date('2026-12-18T20:00:00Z')
const JAN = new Date('2027-01-02T10:00:00Z')

function at(spec: string, now = SAT) {
  return resolveTime(spec, now)
}

describe('logical days', () => {
  it('reads today and yesterday on 04:00 IST boundaries', () => {
    expect(at('today')).toEqual({
      from: '2026-12-18T22:30:00.000Z',
      to: '2026-12-19T22:30:00.000Z',
    })
    expect(at('yesterday')).toEqual({
      from: '2026-12-17T22:30:00.000Z',
      to: '2026-12-18T22:30:00.000Z',
    })
  })

  it('still counts 01:30 IST as the previous logical day', () => {
    expect(at('today', AFTER_MIDNIGHT)).toEqual({
      from: '2026-12-17T22:30:00.000Z',
      to: '2026-12-18T22:30:00.000Z',
    })
    expect(at('yesterday', AFTER_MIDNIGHT)).toEqual({
      from: '2026-12-16T22:30:00.000Z',
      to: '2026-12-17T22:30:00.000Z',
    })
  })

  it('reads the day before yesterday', () => {
    expect(at('the day before yesterday').from).toBe('2026-12-16T22:30:00.000Z')
  })

  it('reads an ISO date as that logical day', () => {
    expect(at('2026-12-17')).toEqual({
      from: '2026-12-16T22:30:00.000Z',
      to: '2026-12-17T22:30:00.000Z',
    })
  })
})

describe('parts of the day', () => {
  it('cuts a day into morning, afternoon, evening and night', () => {
    expect(at('yesterday morning')).toEqual({
      from: '2026-12-17T22:30:00.000Z',
      to: '2026-12-18T06:30:00.000Z',
    })
    expect(at('yesterday afternoon')).toEqual({
      from: '2026-12-18T06:30:00.000Z',
      to: '2026-12-18T11:30:00.000Z',
    })
    expect(at('yesterday evening')).toEqual({
      from: '2026-12-18T11:30:00.000Z',
      to: '2026-12-18T15:30:00.000Z',
    })
    expect(at('yesterday night')).toEqual({
      from: '2026-12-18T15:30:00.000Z',
      to: '2026-12-18T22:30:00.000Z',
    })
  })

  it('reads tonight, last night and this morning', () => {
    expect(at('tonight')).toEqual({
      from: '2026-12-19T15:30:00.000Z',
      to: '2026-12-19T22:30:00.000Z',
    })
    expect(at('last night', AFTER_MIDNIGHT)).toEqual({
      from: '2026-12-17T15:30:00.000Z',
      to: '2026-12-17T22:30:00.000Z',
    })
    expect(at('this morning').from).toBe('2026-12-18T22:30:00.000Z')
  })

  it('refuses a part of day on a long period', () => {
    expect(() => at('last week morning')).toThrow(RangeError)
  })
})

describe('weekdays', () => {
  it('finds the last Tuesday and its afternoon', () => {
    expect(at('last Tuesday')).toEqual({
      from: '2026-12-14T22:30:00.000Z',
      to: '2026-12-15T22:30:00.000Z',
    })
    expect(at('last Tuesday afternoon')).toEqual({
      from: '2026-12-15T06:30:00.000Z',
      to: '2026-12-15T11:30:00.000Z',
    })
    expect(at('on Tuesday').from).toBe('2026-12-14T22:30:00.000Z')
  })

  it('uses today for a bare weekday that is today and a week ago for "last"', () => {
    expect(at('Saturday').from).toBe('2026-12-18T22:30:00.000Z')
    expect(at('last Saturday').from).toBe('2026-12-11T22:30:00.000Z')
  })
})

describe('weeks, months and years', () => {
  it('starts weeks on Monday', () => {
    expect(at('this week')).toEqual({
      from: '2026-12-13T22:30:00.000Z',
      to: '2026-12-20T22:30:00.000Z',
    })
    expect(at('last week')).toEqual({
      from: '2026-12-06T22:30:00.000Z',
      to: '2026-12-13T22:30:00.000Z',
    })
  })

  it('crosses the new year in a week', () => {
    expect(at('this week', JAN)).toEqual({
      from: '2026-12-27T22:30:00.000Z',
      to: '2027-01-03T22:30:00.000Z',
    })
    expect(at('last month', JAN)).toEqual({
      from: '2026-11-30T22:30:00.000Z',
      to: '2026-12-31T22:30:00.000Z',
    })
  })

  it('reads this and last month and year', () => {
    expect(at('this month')).toEqual({
      from: '2026-11-30T22:30:00.000Z',
      to: '2026-12-31T22:30:00.000Z',
    })
    expect(at('last month')).toEqual({
      from: '2026-10-31T22:30:00.000Z',
      to: '2026-11-30T22:30:00.000Z',
    })
    expect(at('this year')).toEqual({
      from: '2025-12-31T22:30:00.000Z',
      to: '2026-12-31T22:30:00.000Z',
    })
    expect(at('last year').from).toBe('2024-12-31T22:30:00.000Z')
  })

  it('reads a month name as its latest past or current occurrence', () => {
    expect(at('March')).toEqual({
      from: '2026-02-28T22:30:00.000Z',
      to: '2026-03-31T22:30:00.000Z',
    })
    expect(at('in december')).toEqual(at('this month'))
    expect(at('December', new Date('2026-01-10T10:00:00Z')).from).toBe('2025-11-30T22:30:00.000Z')
    expect(at('March 2025').from).toBe('2025-02-28T22:30:00.000Z')
  })

  it('reads a month and day, in either order, with the latest past year', () => {
    const fifth = { from: '2026-03-04T22:30:00.000Z', to: '2026-03-05T22:30:00.000Z' }
    expect(at('5 March')).toEqual(fifth)
    expect(at('March 5th')).toEqual(fifth)
    expect(at('the 5th of March')).toEqual(fifth)
    expect(at('March 5, 2025').from).toBe('2025-03-04T22:30:00.000Z')
    expect(at('December 25').from).toBe('2025-12-24T22:30:00.000Z')
    expect(at('Dec 19').from).toBe('2026-12-18T22:30:00.000Z')
  })

  it('handles a leap day', () => {
    expect(at('February 29', new Date('2028-06-01T10:00:00Z')).from).toBe(
      '2028-02-28T22:30:00.000Z',
    )
    expect(() => at('February 30')).toThrow(RangeError)
  })
})

describe('trailing ranges', () => {
  it('counts days back from the end of today', () => {
    expect(at('last 7 days')).toEqual({
      from: '2026-12-12T22:30:00.000Z',
      to: '2026-12-19T22:30:00.000Z',
    })
    expect(at('past 2 weeks').from).toBe('2026-12-05T22:30:00.000Z')
    expect(at('past month').from).toBe('2026-11-19T22:30:00.000Z')
  })

  it('counts hours back from now', () => {
    expect(at('past 3 hours')).toEqual({
      from: '2026-12-19T07:00:00.000Z',
      to: '2026-12-19T10:00:00.000Z',
    })
  })
})

describe('ISO ranges', () => {
  it('takes whole logical days for date-only ends', () => {
    expect(at('2026-12-01/2026-12-05')).toEqual({
      from: '2026-11-30T22:30:00.000Z',
      to: '2026-12-05T22:30:00.000Z',
    })
    expect(at('2026-12-01 to 2026-12-02').to).toBe('2026-12-02T22:30:00.000Z')
  })

  it('takes exact instants, reading no zone as IST', () => {
    expect(at('2026-12-01T10:00:00Z/2026-12-01T12:00:00Z')).toEqual({
      from: '2026-12-01T10:00:00.000Z',
      to: '2026-12-01T12:00:00.000Z',
    })
    expect(at('2026-12-01T10:00/2026-12-01T12:00')).toEqual({
      from: '2026-12-01T04:30:00.000Z',
      to: '2026-12-01T06:30:00.000Z',
    })
    expect(at('2026-12-01T10:00+0530/2026-12-01T12:00+05:30').from).toBe('2026-12-01T04:30:00.000Z')
  })
})

describe('refusals', () => {
  it.each(['', 'blah', 'last', 'next Tuesday', 'last week of March'])('rejects %j', (spec) => {
    expect(() => at(spec)).toThrow(RangeError)
  })

  it('rejects an impossible ISO time', () => {
    expect(() => at('2026-12-01T99:00/2026-12-02')).toThrow(RangeError)
  })
})

describe('tool bounds', () => {
  it('lets a phrase give its own start or end', () => {
    expect(bound('yesterday', SAT, 'from')).toBe('2026-12-17T22:30:00.000Z')
    expect(bound('yesterday', SAT, 'to')).toBe('2026-12-18T22:30:00.000Z')
  })

  it('takes ISO values as given', () => {
    expect(bound('2026-12-17T10:00:00Z', SAT, 'from')).toBe('2026-12-17T10:00:00.000Z')
    expect(bound('2026-12-17', SAT, 'to')).toBe('2026-12-17T22:30:00.000Z')
    expect(isIso(' 2026-12-17 ')).toBe(true)
    expect(isIso('yesterday')).toBe(false)
    expect(boundsOf('2026-12-15', 'yesterday', SAT)).toEqual({
      from: '2026-12-14T22:30:00.000Z',
      to: '2026-12-18T22:30:00.000Z',
    })
  })
})

describe('findTime', () => {
  it('finds the first readable phrase in a question', () => {
    expect(findTime('What did I do last Tuesday afternoon?', SAT)).toEqual(
      at('last Tuesday afternoon'),
    )
    expect(findTime('how long did I code yesterday', SAT)).toEqual(at('yesterday'))
    expect(findTime('meetings in March 2026', SAT)).toEqual(at('March 2026'))
  })

  it('ignores the verb "may" and finds nothing without a phrase', () => {
    expect(findTime('I may have seen the error', SAT)).toBeNull()
    expect(findTime('what is the error code', SAT)).toBeNull()
  })

  it('skips a phrase it cannot read', () => {
    expect(findTime('on February 30 or yesterday', SAT)).toEqual(at('yesterday'))
  })
})
