import type { Query } from '@smt/db'
import { iso } from './clock.ts'

export type Draft = {
  id: string
  text: string
  asked_at: string
  answer: string | null
  evidence: string[]
}

export type Review = 'accepted' | 'rejected'

export type VariantView = { name: string; correct: number; n: number; accuracy: number | null }
export type CheckView = { name: string; pass: boolean; detail: string }
export type ReportView = {
  run_id: string
  generated_at: string
  variants: VariantView[]
  pass: boolean
  checks: CheckView[]
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

export async function listDrafts(q: Query): Promise<Draft[]> {
  const rows = await q(
    `SELECT id, text, asked_at, gold FROM eval_questions
     WHERE status = 'draft' ORDER BY asked_at DESC, id`,
  )
  return rows.map((r) => {
    const gold = (r.gold ?? {}) as { answer?: unknown; ids?: unknown }
    return {
      id: String(r.id),
      text: String(r.text),
      asked_at: iso(r.asked_at),
      answer: typeof gold.answer === 'string' ? gold.answer : null,
      evidence: Array.isArray(gold.ids) ? gold.ids.map(String) : [],
    }
  })
}

export async function review(q: Query, id: string, status: Review): Promise<boolean> {
  const rows = await q(
    `UPDATE eval_questions SET status = $2 WHERE id = $1 AND status = 'draft' RETURNING id`,
    [id, status],
  )
  return rows.length === 1
}

export async function latestReport(q: Query): Promise<ReportView | null> {
  const rows = await q(
    `SELECT id, summary FROM eval_runs WHERE summary IS NOT NULL ORDER BY started_at DESC, id DESC LIMIT 1`,
  )
  const row = rows[0]
  if (!row) return null
  const s = (row.summary ?? {}) as {
    generated_at?: unknown
    variants?: Record<string, { overall?: { n?: unknown; correct?: unknown; accuracy?: unknown } }>
    win?: { pass?: unknown; checks?: { name?: unknown; pass?: unknown; detail?: unknown }[] }
  }
  return {
    run_id: String(row.id),
    generated_at: typeof s.generated_at === 'string' ? s.generated_at : '',
    variants: Object.entries(s.variants ?? {}).map(([name, v]) => ({
      name,
      correct: num(v.overall?.correct),
      n: num(v.overall?.n),
      accuracy: typeof v.overall?.accuracy === 'number' ? v.overall.accuracy : null,
    })),
    pass: s.win?.pass === true,
    checks: (s.win?.checks ?? []).map((c) => ({
      name: String(c.name),
      pass: c.pass === true,
      detail: String(c.detail),
    })),
  }
}

export function percent(accuracy: number | null): string {
  return accuracy === null ? 'n/a' : `${(accuracy * 100).toFixed(1)}%`
}
