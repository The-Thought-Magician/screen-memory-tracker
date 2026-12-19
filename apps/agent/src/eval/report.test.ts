import { type EvalVariant, upsertRows } from '@smt/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { memoryDb, NOW, type Seeded } from '../../test/pg.ts'
import { formatReport, report, type Scored, summarise, winRule } from './report.ts'

let n = 0
const row = (
  variant: EvalVariant,
  question: string,
  correct: boolean | null,
  over: Partial<Scored> = {},
): Scored => ({
  question_id: question,
  variant,
  type: 'count',
  gold_kind: 'number',
  answer_text: 'Three.',
  cited: 1,
  dropped: 0,
  input_tokens: 10_000,
  output_tokens: 100,
  turns: variant === 'full' ? 3 : 1,
  correct,
  created_at: `2026-12-18T00:00:${String(n++ % 60).padStart(2, '0')}.000Z`,
  ...over,
})

function pairs(count: number, b0Right: number, fullRight: number, over: Partial<Scored> = {}) {
  return Array.from({ length: count }, (_, i) => [
    row('b0', `${over.type ?? 'count'}${i}`, i < b0Right, over),
    row('full', `${over.type ?? 'count'}${i}`, i < fullRight, over),
  ]).flat()
}

describe('summarise', () => {
  it('reports accuracy with Wilson intervals per variant and type', () => {
    const s = summarise(pairs(10, 5, 7), 'r1', NOW)
    expect(s.variants.full?.overall).toMatchObject({ n: 10, correct: 7, accuracy: 0.7 })
    expect(s.variants.full?.overall.ci[0]).toBeCloseTo(0.3967, 3)
    expect(s.variants.b0?.by_type.count).toMatchObject({ n: 10, correct: 5 })
    expect(s.variants.full).toMatchObject({ turns: 3, input_tokens: 10_000, output_tokens: 100 })
  })

  it('pairs questions and runs McNemar on the disagreements', () => {
    const rows = [
      ...Array.from({ length: 8 }, (_, i) => [
        row('b0', `a${i}`, false),
        row('full', `a${i}`, true),
      ]).flat(),
      ...Array.from({ length: 2 }, (_, i) => [
        row('b0', `b${i}`, true),
        row('full', `b${i}`, false),
      ]).flat(),
      row('b0', 'solo', true),
    ]
    const { paired } = summarise(rows, null, NOW)
    expect(paired).toMatchObject({ n: 10, full_only: 8, b0_only: 2 })
    expect(paired.p).toBeCloseTo(0.109375, 6)
  })

  it('keeps the latest result per question and variant, and leaves ungraded ones out of accuracy', () => {
    const rows = [
      row('full', 'q1', false),
      { ...row('full', 'q1', true), created_at: '2026-12-19T00:00:00.000Z' },
      row('full', 'q2', null),
    ]
    const v = summarise(rows, null, NOW).variants.full
    expect(v).toMatchObject({ results: 2, ungraded: 1 })
    expect(v?.overall).toMatchObject({ n: 1, correct: 1 })
  })

  it('computes citation validity and abstention precision and recall', () => {
    const rows = [
      row('full', 'a', true, {
        cited: 3,
        dropped: 1,
        gold_kind: 'abstain',
        answer_text: 'Not found in memory.',
      }),
      row('full', 'b', true, {
        cited: 1,
        dropped: 0,
        gold_kind: 'abstain',
        answer_text: 'No record of it.',
      }),
      row('full', 'c', false, {
        cited: 0,
        dropped: 0,
        gold_kind: 'abstain',
        answer_text: 'You used it.',
      }),
      row('full', 'd', false, { cited: 0, dropped: 0, answer_text: 'There is no record.' }),
      row('full', 'e', true, {
        cited: 0,
        dropped: 0,
        answer_text: 'Three.\n\nCoverage: there was no tracking after 18:00.',
      }),
    ]
    const v = summarise(rows, null, NOW).variants.full
    expect(v?.citation_validity).toBeCloseTo(4 / 5)
    expect(v?.abstention.precision).toBeCloseTo(2 / 3)
    expect(v?.abstention.recall).toBeCloseTo(2 / 3)
  })
})

describe('win rule', () => {
  const check = (rows: Scored[]) => summarise(rows, null, NOW).win
  const names = (rows: Scored[]) =>
    check(rows)
      .checks.filter((c) => !c.pass)
      .map((c) => c.name)

  it('passes when full gains 10 points, holds every type, cites well and stays cheap', () => {
    const win = check(pairs(20, 10, 12))
    expect(win.pass).toBe(true)
    expect(win.checks.map((c) => c.name)).toEqual([
      'overall gain',
      'type count',
      'citation validity',
      'input tokens',
    ])
  })

  it('fails when the gain is under 10 points', () => {
    expect(names(pairs(20, 10, 11))).toEqual(['overall gain'])
  })

  it('fails a type with 15 or more questions that is more than 5 points worse', () => {
    const rows = [...pairs(20, 0, 20, { type: 'a' }), ...pairs(20, 16, 14, { type: 'b' })]
    expect(names(rows)).toEqual(['type b'])
  })

  it('ignores a type with fewer than 15 questions', () => {
    const rows = [...pairs(20, 10, 16, { type: 'a' }), ...pairs(14, 14, 0, { type: 'b' })]
    expect(check(rows).checks.map((c) => c.name)).not.toContain('type b')
  })

  it('fails on citation validity under 95 percent or 40k input tokens', () => {
    expect(names(pairs(20, 10, 12, { cited: 9, dropped: 1 }))).toEqual(['citation validity'])
    expect(names(pairs(20, 10, 12, { input_tokens: 40_000 }))).toEqual(['input tokens'])
  })

  it('fails without paired questions', () => {
    expect(winRule([], undefined).pass).toBe(false)
  })

  it('prints the verdict and the checks', () => {
    const text = formatReport(summarise(pairs(20, 10, 12), 'r1', NOW)).join('\n')
    expect(text).toContain('run r1')
    expect(text).toContain('b0: 10/20 correct, 50.0%')
    expect(text).toContain('McNemar exact p')
    expect(text).toContain('win rule: PASS')
  })
})

describe('report', () => {
  let db: Seeded
  beforeAll(async () => {
    db = await memoryDb(false)
    await upsertRows(db.q, 'eval_questions', [
      {
        id: 'q1',
        text: 't',
        type: 'count',
        asked_at: '2026-12-18T00:00:00Z',
        source: 'sql',
        status: 'accepted',
        created_at: '2026-12-18T00:00:00Z',
        gold_kind: 'number',
        gold: { value: 3 },
      },
    ])
    await upsertRows(db.q, 'eval_runs', [
      { id: 'run1', started_at: '2026-12-18T00:00:00Z', variants: ['b0', 'full'], summary: null },
    ])
    await upsertRows(
      db.q,
      'eval_results',
      (['b0', 'full'] as const).map((variant) => ({
        id: `r-${variant}`,
        run_id: 'run1',
        variant,
        question_id: 'q1',
        answer_text: 'Three.',
        cited_ids: ['e1'],
        dropped: 0,
        input_tokens: 500,
        output_tokens: 20,
        turns: 1,
        latency_ms: 10,
        score: variant === 'full' ? 1 : 0,
        correct: variant === 'full',
        grader: 'code',
        created_at: '2026-12-18T00:01:00Z',
      })),
    )
  })
  afterAll(() => db.close())

  it('reads results from the database and stores the summary on the run', async () => {
    const out = await report(db.q, undefined, NOW)
    expect(out.run_id).toBe('run1')
    expect(out.paired).toMatchObject({ n: 1, full_only: 1, b0_only: 0 })
    const stored = await db.q('SELECT summary FROM eval_runs WHERE id = $1', ['run1'])
    expect(stored[0]?.summary).toMatchObject({ run_id: 'run1', paired: { n: 1 } })
    expect(await db.q('SELECT variants FROM eval_runs')).toEqual([{ variants: ['b0', 'full'] }])
  })

  it('limits to one run when given its id', async () => {
    expect((await report(db.q, 'nope', NOW)).variants).toEqual({})
  })
})
