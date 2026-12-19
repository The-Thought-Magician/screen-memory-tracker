import { describe, expect, it } from 'vitest'
import { dayBounds, formatLocal, logicalDay } from '../src/time.ts'

const IST = 330

describe('logicalDay', () => {
  it('keeps 03:59 local on the previous day', () => {
    expect(logicalDay('2026-12-15T22:29:00Z', IST)).toBe('2026-12-15')
  })
  it('starts the new day at 04:00 local', () => {
    expect(logicalDay('2026-12-15T22:30:00Z', IST)).toBe('2026-12-16')
    expect(logicalDay('2026-12-15T22:31:00Z', IST)).toBe('2026-12-16')
  })
  it('rolls over month and year', () => {
    expect(logicalDay('2026-12-31T22:29:00Z', IST)).toBe('2026-12-31')
    expect(logicalDay('2026-12-31T22:30:00Z', IST)).toBe('2027-01-01')
    expect(logicalDay('2027-01-01T01:00:00Z', IST)).toBe('2027-01-01')
    expect(logicalDay('2026-02-28T22:30:00Z', IST)).toBe('2026-03-01')
  })
  it('uses the previous day just after local midnight', () => {
    expect(logicalDay('2026-01-01T00:10:00Z', 0)).toBe('2025-12-31')
    expect(logicalDay('2026-03-01T03:00:00Z', -300)).toBe('2026-02-28')
  })
  it('rejects a bad timestamp', () => {
    expect(() => logicalDay('nope', IST)).toThrow(RangeError)
  })
})

describe('dayBounds', () => {
  it('spans 04:00 to 04:00 local in UTC', () => {
    expect(dayBounds('2026-12-16', IST)).toEqual({
      from: '2026-12-15T22:30:00.000Z',
      to: '2026-12-16T22:30:00.000Z',
    })
  })
  it('handles year rollover and negative offsets', () => {
    expect(dayBounds('2026-12-31', IST).to).toBe('2026-12-31T22:30:00.000Z')
    expect(dayBounds('2026-12-31', -300)).toEqual({
      from: '2026-12-31T09:00:00.000Z',
      to: '2027-01-01T09:00:00.000Z',
    })
  })
  it('round-trips with logicalDay at the edges', () => {
    const { from, to } = dayBounds('2026-03-01', IST)
    expect(logicalDay(from, IST)).toBe('2026-03-01')
    expect(logicalDay(new Date(Date.parse(to) - 1).toISOString(), IST)).toBe('2026-03-01')
    expect(logicalDay(to, IST)).toBe('2026-03-02')
  })
  it('rejects a malformed day', () => {
    expect(() => dayBounds('2026-1-1', IST)).toThrow(RangeError)
  })
})

describe('formatLocal', () => {
  it('labels IST', () => {
    expect(formatLocal('2026-12-16T08:35:00Z', IST)).toBe('Wed 2026-12-16 14:05 IST')
  })
  it('labels other offsets as UTC+hh:mm', () => {
    expect(formatLocal('2026-12-16T08:35:00Z', 0)).toBe('Wed 2026-12-16 08:35 UTC+00:00')
    expect(formatLocal('2026-12-16T08:35:00Z', -330)).toBe('Wed 2026-12-16 03:05 UTC-05:30')
    expect(formatLocal('2026-12-16T08:35:00Z', 60)).toBe('Wed 2026-12-16 09:35 UTC+01:00')
  })
  it('uses the calendar date, not the logical day', () => {
    expect(formatLocal('2026-12-31T20:00:00Z', IST)).toBe('Fri 2027-01-01 01:30 IST')
  })
})
