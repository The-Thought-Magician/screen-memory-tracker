import { migrate, type Query, upsertRows } from '@smt/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { memoryDb } from '../../../packages/db/test/pg.ts'
import { latestReport, listDrafts, percent, review } from '../src/evals.ts'

let q: Query
let close: () => Promise<void>

const question = (id: string, status: string, asked: string, gold: object) => ({
  id,
  text: `Question ${id}?`,
  type: 'content',
  asked_at: asked,
  source: 'claude',
  status,
  created_at: '2026-12-18T00:00:00Z',
  gold_kind: 'ids',
  gold,
})

beforeAll(async () => {
  ;({ q, close } = await memoryDb())
  await migrate(q)
  await upsertRows(q, 'eval_questions', [
    question('a', 'draft', '2026-12-16T00:30:00Z', {
      ids: ['f1', 'f2'],
      need: 1,
      answer: 'A reset.',
    }),
    question('b', 'draft', '2026-12-17T00:30:00Z', { ids: ['f3'], need: 1 }),
    question('c', 'accepted', '2026-12-18T00:30:00Z', { ids: ['f4'], need: 1 }),
    question('d', 'rejected', '2026-12-18T00:30:00Z', { ids: ['f5'], need: 1 }),
  ])
})
afterAll(() => close())

describe('drafts', () => {
  it('lists only drafts, newest first, with the expected answer and evidence', async () => {
    expect(await listDrafts(q)).toEqual([
      {
        id: 'b',
        text: 'Question b?',
        asked_at: '2026-12-17T00:30:00.000Z',
        answer: null,
        evidence: ['f3'],
      },
      {
        id: 'a',
        text: 'Question a?',
        asked_at: '2026-12-16T00:30:00.000Z',
        answer: 'A reset.',
        evidence: ['f1', 'f2'],
      },
    ])
  })

  it('accepts or rejects a draft once and leaves decided questions alone', async () => {
    expect(await review(q, 'a', 'accepted')).toBe(true)
    expect(await review(q, 'a', 'rejected')).toBe(false)
    expect(await review(q, 'c', 'rejected')).toBe(false)
    expect(await review(q, 'missing', 'accepted')).toBe(false)
    expect(await review(q, 'b', 'rejected')).toBe(true)
    const rows = await q('SELECT id, status FROM eval_questions ORDER BY id')
    expect(rows.map((r) => r.status)).toEqual(['accepted', 'rejected', 'accepted', 'rejected'])
    expect(await listDrafts(q)).toEqual([])
  })
})

describe('latest report', () => {
  it('is null until a run has a summary', async () => {
    await upsertRows(q, 'eval_runs', [
      { id: 'r0', started_at: '2026-12-18T00:00:00Z', variants: ['b0'], summary: null },
    ])
    expect(await latestReport(q)).toBeNull()
  })

  it('reads the newest summary into accuracy per variant and the win rule', async () => {
    const summary = (pass: boolean, correct: number) => ({
      generated_at: '2026-12-19T00:00:00.000Z',
      variants: { full: { overall: { n: 20, correct, accuracy: correct / 20 } } },
      win: { pass, checks: [{ name: 'overall gain', pass, detail: 'full is above b0' }] },
    })
    await upsertRows(q, 'eval_runs', [
      {
        id: 'r1',
        started_at: '2026-12-18T01:00:00Z',
        variants: ['full'],
        summary: summary(false, 10),
      },
      {
        id: 'r2',
        started_at: '2026-12-19T01:00:00Z',
        variants: ['full'],
        summary: summary(true, 15),
      },
    ])
    expect(await latestReport(q)).toEqual({
      run_id: 'r2',
      generated_at: '2026-12-19T00:00:00.000Z',
      variants: [{ name: 'full', correct: 15, n: 20, accuracy: 0.75 }],
      pass: true,
      checks: [{ name: 'overall gain', pass: true, detail: 'full is above b0' }],
    })
  })

  it('survives a summary with missing parts', async () => {
    await upsertRows(q, 'eval_runs', [
      { id: 'r3', started_at: '2026-12-20T01:00:00Z', variants: [], summary: {} },
    ])
    expect(await latestReport(q)).toEqual({
      run_id: 'r3',
      generated_at: '',
      variants: [],
      pass: false,
      checks: [],
    })
  })

  it('writes accuracy as a percentage', () => {
    expect(percent(0.7)).toBe('70.0%')
    expect(percent(null)).toBe('n/a')
  })
})
