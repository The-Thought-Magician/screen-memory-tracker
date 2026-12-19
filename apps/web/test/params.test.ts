import { describe, expect, it } from 'vitest'
import { first } from '../src/params.ts'

describe('first', () => {
  it('returns a single value, the first of a list, or undefined', () => {
    expect(first('a')).toBe('a')
    expect(first(['a', 'b'])).toBe('a')
    expect(first(undefined)).toBeUndefined()
  })
})
