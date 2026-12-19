import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { memoryDb, type Seeded } from '../test/pg.ts'
import { checkAnswer, checkCitations, compose, rangeOf, unverifiedNumbers } from './cite.ts'

const DAY = { from: '2026-12-16T22:30:00.000Z', to: '2026-12-17T22:30:00.000Z' }
let db: Seeded
beforeAll(async () => {
  db = await memoryDb()
})
afterAll(() => db.close())

describe('unverifiedNumbers', () => {
  it('flags numbers that no source contains', () => {
    expect(
      unverifiedNumbers('34 minutes, then 12.5 and 1,200', ['{"active_min":34}', 'x 12.5']),
    ).toEqual(['1,200'])
  })

  it('compares values, not spelling', () => {
    expect(unverifiedNumbers('1200 and 34.0', ['1,200', '34'])).toEqual([])
  })

  it('finds clock times and dates in the source text', () => {
    expect(unverifiedNumbers('At 10:35 IST on 2026-12-17.', ['Thu 2026-12-17 10:35 IST'])).toEqual(
      [],
    )
  })
})

describe('rangeOf', () => {
  it('returns null for text it cannot read', () => {
    expect(rangeOf('whenever', new Date('2026-12-19T10:00:00Z'))).toBeNull()
    expect(rangeOf('yesterday', new Date('2026-12-19T10:00:00Z'))).not.toBeNull()
  })
})

describe('checkCitations', () => {
  it('keeps rows inside the range, takes the kind from the database and drops the rest', async () => {
    const out = await checkCitations(
      db.q,
      [
        { id: 'e1', kind: 'card' },
        { id: 'c2', kind: 'card' },
        { id: 'f2', kind: 'capture' },
        { id: 'e0', kind: 'episode' },
        { id: 'zzz', kind: 'capture' },
      ],
      DAY,
      'day',
    )
    expect(out.cited.map((c) => [c.id, c.kind])).toEqual([
      ['e1', 'episode'],
      ['c2', 'card'],
      ['f2', 'capture'],
    ])
    expect(out.dropped).toEqual(['e0: outside day', 'zzz: no such row'])
  })

  it('keeps a row that overlaps the range edge', async () => {
    const edge = { from: '2026-12-17T05:10:00Z', to: '2026-12-17T05:15:00Z' }
    const out = await checkCitations(db.q, [{ id: 'e1', kind: 'episode' }], edge, 'edge')
    expect(out.cited).toHaveLength(1)
  })

  it('skips the range check without a range and does not query for no claims', async () => {
    const all = await checkCitations(db.q, [{ id: 'e0', kind: 'episode' }], null, 'any')
    expect(all.cited).toHaveLength(1)
    expect(await checkCitations(db.q, [], DAY, 'day')).toEqual({ cited: [], dropped: [] })
  })
})

describe('compose and checkAnswer', () => {
  it('adds only the notes that apply', () => {
    expect(compose({ text: ' hi ', coverage_note: ' ' }, [], [])).toBe('hi')
    expect(compose({ text: 'hi', coverage_note: 'off at night' }, ['a'], ['7'])).toBe(
      'hi\n\nCoverage: off at night\n\nRemoved 1 citation(s) that could not be verified.\n\nNumbers not found in the tool output: 7.',
    )
  })

  it('checks citations and numbers together', async () => {
    const out = await checkAnswer(
      db.q,
      { text: 'Saw it 3 times', cited: [{ id: 'f1', kind: 'capture' }], coverage_note: '' },
      { range: DAY, label: 'day' },
      ['Thu 2026-12-17'],
    )
    expect(out.cited.map((c) => c.id)).toEqual(['f1'])
    expect(out.unverified).toEqual(['3'])
    expect(out.text).toBe('Saw it 3 times\n\nNumbers not found in the tool output: 3.')
  })
})
