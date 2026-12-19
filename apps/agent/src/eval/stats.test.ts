import { describe, expect, it } from 'vitest'
import { mcnemar, wilson } from './stats.ts'

describe('wilson', () => {
  it('matches the textbook interval for 7 of 10', () => {
    const [lo, hi] = wilson(7, 10)
    expect(lo).toBeCloseTo(0.3967, 3)
    expect(hi).toBeCloseTo(0.8922, 3)
  })

  it('keeps the bounds inside 0 and 1 and handles no data', () => {
    const [lo, hi] = wilson(0, 10)
    expect(lo).toBe(0)
    expect(hi).toBeCloseTo(0.2775, 3)
    expect(wilson(10, 10)[1]).toBe(1)
    expect(wilson(0, 0)).toEqual([0, 1])
  })

  it('is about 7 points either side at n = 150 and 70 percent', () => {
    const [lo, hi] = wilson(105, 150)
    expect(0.7 - lo).toBeCloseTo(0.0728, 2)
    expect(hi - 0.7).toBeCloseTo(0.0674, 2)
  })
})

describe('mcnemar', () => {
  it('gives the exact two-sided binomial p', () => {
    expect(mcnemar(8, 2)).toBeCloseTo(112 / 1024, 10)
    expect(mcnemar(2, 8)).toBeCloseTo(112 / 1024, 10)
    expect(mcnemar(10, 0)).toBeCloseTo(2 / 1024, 10)
  })

  it('is 1 when nothing differs or the split is even', () => {
    expect(mcnemar(0, 0)).toBe(1)
    expect(mcnemar(5, 5)).toBe(1)
    expect(mcnemar(3, 3)).toBe(1)
  })
})
