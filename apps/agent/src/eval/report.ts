import { type EvalVariant, type Query, upsertRows } from '@smt/db'
import { bodyOf } from '../cite.ts'
import { abstained } from './grade.ts'
import { mcnemar, wilson } from './stats.ts'

export const WIN_POINTS = 0.1
export const WORST_TYPE_POINTS = 0.05
export const TYPE_MIN_N = 15
export const CITATION_MIN = 0.95
export const INPUT_TOKENS_MAX = 40_000

export type Scored = {
  question_id: string
  variant: EvalVariant
  type: string
  gold_kind: string
  answer_text: string
  cited: number
  dropped: number
  input_tokens: number
  output_tokens: number
  turns: number
  correct: boolean | null
  created_at: string
}

export type Cell = { n: number; correct: number; accuracy: number | null; ci: [number, number] }
export type Abstention = { precision: number | null; recall: number | null }

export type VariantReport = {
  results: number
  ungraded: number
  overall: Cell
  by_type: Record<string, Cell>
  citation_validity: number | null
  abstention: Abstention
  input_tokens: number
  output_tokens: number
  turns: number
}

export type Check = { name: string; pass: boolean; detail: string }

export type Summary = {
  run_id: string | null
  generated_at: string
  variants: Partial<Record<EvalVariant, VariantReport>>
  paired: { n: number; full_only: number; b0_only: number; p: number }
  win: { pass: boolean; checks: Check[] }
}

const ratio = (a: number, b: number) => (b === 0 ? null : a / b)
const mean = (values: number[]) => values.reduce((n, v) => n + v, 0) / Math.max(1, values.length)

function cell(rows: readonly Scored[]): Cell {
  const graded = rows.filter((r) => r.correct !== null)
  const correct = graded.filter((r) => r.correct).length
  return {
    n: graded.length,
    correct,
    accuracy: ratio(correct, graded.length),
    ci: wilson(correct, graded.length),
  }
}

function latest(rows: readonly Scored[]): Scored[] {
  const byKey = new Map<string, Scored>()
  for (const row of [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    byKey.set(`${row.variant}|${row.question_id}`, row)
  }
  return [...byKey.values()]
}

function variantReport(rows: readonly Scored[]): VariantReport {
  const types = [...new Set(rows.map((r) => r.type))].sort()
  const predicted = rows.filter((r) => abstained(bodyOf(r.answer_text)))
  const actual = rows.filter((r) => r.gold_kind === 'abstain')
  const hits = predicted.filter((r) => r.gold_kind === 'abstain').length
  const answered = rows.filter((r) => r.turns > 0)
  const cited = rows.reduce((n, r) => n + r.cited, 0)
  const dropped = rows.reduce((n, r) => n + r.dropped, 0)
  return {
    results: rows.length,
    ungraded: rows.filter((r) => r.correct === null).length,
    overall: cell(rows),
    by_type: Object.fromEntries(types.map((t) => [t, cell(rows.filter((r) => r.type === t))])),
    citation_validity: ratio(cited, cited + dropped),
    abstention: { precision: ratio(hits, predicted.length), recall: ratio(hits, actual.length) },
    input_tokens: mean(answered.map((r) => r.input_tokens)),
    output_tokens: mean(answered.map((r) => r.output_tokens)),
    turns: mean(answered.map((r) => r.turns)),
  }
}

const points = (n: number) => `${(n * 100).toFixed(1)} points`

export function winRule(
  pairs: readonly { b0: Scored; full: Scored }[],
  full: VariantReport | undefined,
): { pass: boolean; checks: Check[] } {
  const accuracy = (rows: readonly Scored[]) => mean(rows.map((r) => (r.correct ? 1 : 0)))
  const b0 = pairs.map((p) => p.b0)
  const fl = pairs.map((p) => p.full)
  const gain = pairs.length === 0 ? null : accuracy(fl) - accuracy(b0)
  const checks: Check[] = [
    {
      name: 'overall gain',
      pass: gain !== null && gain >= WIN_POINTS - 1e-9,
      detail:
        gain === null
          ? 'no paired questions'
          : `full is ${points(gain)} above b0, needs ${points(WIN_POINTS)}`,
    },
  ]
  for (const type of [...new Set(pairs.map((p) => p.b0.type))].sort()) {
    const own = pairs.filter((p) => p.b0.type === type)
    if (own.length < TYPE_MIN_N) continue
    const diff = accuracy(own.map((p) => p.full)) - accuracy(own.map((p) => p.b0))
    checks.push({
      name: `type ${type}`,
      pass: diff >= -WORST_TYPE_POINTS - 1e-9,
      detail: `n ${own.length}, full minus b0 ${points(diff)}, may not fall below -${points(WORST_TYPE_POINTS)}`,
    })
  }
  const validity = full?.citation_validity ?? null
  checks.push({
    name: 'citation validity',
    pass: validity !== null && validity >= CITATION_MIN,
    detail:
      validity === null ? 'no citations' : `${points(validity)}, needs ${points(CITATION_MIN)}`,
  })
  const tokens = full?.input_tokens ?? null
  checks.push({
    name: 'input tokens',
    pass: tokens !== null && tokens < INPUT_TOKENS_MAX,
    detail:
      tokens === null
        ? 'no full results'
        : `${Math.round(tokens)} per question, must stay under ${INPUT_TOKENS_MAX}`,
  })
  return { pass: checks.every((c) => c.pass), checks }
}

export function summarise(all: readonly Scored[], runId: string | null, now: Date): Summary {
  const rows = latest(all)
  const of = (variant: EvalVariant) => rows.filter((r) => r.variant === variant)
  const variants: Summary['variants'] = {}
  for (const variant of ['b0', 'full'] as const) {
    if (of(variant).length > 0) variants[variant] = variantReport(of(variant))
  }
  const full = new Map(of('full').map((r) => [r.question_id, r]))
  const pairs = of('b0').flatMap((b0) => {
    const other = full.get(b0.question_id)
    return other && other.correct !== null && b0.correct !== null ? [{ b0, full: other }] : []
  })
  const fullOnly = pairs.filter((p) => p.full.correct && !p.b0.correct).length
  const b0Only = pairs.filter((p) => !p.full.correct && p.b0.correct).length
  return {
    run_id: runId,
    generated_at: now.toISOString(),
    variants,
    paired: { n: pairs.length, full_only: fullOnly, b0_only: b0Only, p: mcnemar(fullOnly, b0Only) },
    win: winRule(pairs, variants.full),
  }
}

const SELECT = `
SELECT r.question_id, r.variant, q.type, q.gold_kind, r.answer_text,
  cardinality(r.cited_ids)::int AS cited, r.dropped, r.input_tokens, r.output_tokens, r.turns,
  r.correct, r.created_at
FROM eval_results r JOIN eval_questions q ON q.id = r.question_id
WHERE $1::text IS NULL OR r.run_id = $1`

export async function loadScored(writer: Query, runId: string | null): Promise<Scored[]> {
  const rows = await writer(SELECT, [runId])
  return rows.map((r) => ({
    question_id: String(r.question_id),
    variant: r.variant as EvalVariant,
    type: String(r.type),
    gold_kind: String(r.gold_kind),
    answer_text: String(r.answer_text),
    cited: Number(r.cited),
    dropped: Number(r.dropped),
    input_tokens: Number(r.input_tokens),
    output_tokens: Number(r.output_tokens),
    turns: Number(r.turns),
    correct: r.correct === null ? null : Boolean(r.correct),
    created_at: new Date(r.created_at as Date | string).toISOString(),
  }))
}

export async function latestRunId(writer: Query): Promise<string | null> {
  const rows = await writer('SELECT id FROM eval_runs ORDER BY started_at DESC, id DESC LIMIT 1')
  return rows[0] ? String(rows[0].id) : null
}

export async function report(
  writer: Query,
  runId: string | undefined,
  now: Date,
): Promise<Summary> {
  const target = runId ?? (await latestRunId(writer))
  const summary = summarise(await loadScored(writer, runId ?? null), target, now)
  if (target !== null) {
    const run = await writer('SELECT started_at, variants FROM eval_runs WHERE id = $1', [target])
    if (run[0]) {
      await upsertRows(writer, 'eval_runs', [
        {
          id: target,
          started_at: new Date(run[0].started_at as Date | string).toISOString(),
          variants: run[0].variants,
          summary,
        },
      ])
    }
  }
  return summary
}

const pct = (n: number | null) => (n === null ? 'n/a' : `${(n * 100).toFixed(1)}%`)
const cellLine = (c: Cell) =>
  `${c.correct}/${c.n} correct, ${pct(c.accuracy)} (95% ${pct(c.ci[0])} to ${pct(c.ci[1])})`

export function formatReport(s: Summary): string[] {
  const lines = [`run ${s.run_id ?? 'all'}`]
  for (const [name, v] of Object.entries(s.variants)) {
    lines.push(
      `${name}: ${cellLine(v.overall)}, ${v.ungraded} ungraded`,
      `  citations valid ${pct(v.citation_validity)}, abstention precision ${pct(v.abstention.precision)} recall ${pct(v.abstention.recall)}`,
      `  ${Math.round(v.input_tokens)} tokens in, ${Math.round(v.output_tokens)} out, ${v.turns.toFixed(1)} turns per question`,
    )
    for (const [type, c] of Object.entries(v.by_type)) lines.push(`  ${type}: ${cellLine(c)}`)
  }
  const { paired } = s
  lines.push(
    `paired: ${paired.n} questions, full right and b0 wrong ${paired.full_only}, the reverse ${paired.b0_only}, McNemar exact p ${paired.p.toFixed(4)}`,
    `win rule: ${s.win.pass ? 'PASS' : 'FAIL'}`,
  )
  for (const c of s.win.checks) lines.push(`  ${c.pass ? 'ok' : 'fail'} ${c.name}: ${c.detail}`)
  return lines
}
