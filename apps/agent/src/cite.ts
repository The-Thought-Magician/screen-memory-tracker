import type { Query } from '@smt/db'
import type { Cited } from '@smt/relay'
import { type Range, resolveTime } from './mcp/timespec.ts'

export type Claim = { id: string; kind: string }
export type Checked = {
  cited: Cited[]
  dropped: string[]
  unverified: string[]
  text: string
}

const NUMBER = /\d+(?:[.,]\d+)*/g

function numbers(text: string): Map<string, number> {
  const found = new Map<string, number>()
  for (const hit of text.matchAll(NUMBER)) found.set(hit[0], Number(hit[0].replaceAll(',', '')))
  return found
}

export function unverifiedNumbers(text: string, sources: string[]): string[] {
  const known = new Set<number>()
  for (const source of sources) for (const n of numbers(source).values()) known.add(n)
  return [...numbers(text)].filter(([, n]) => !known.has(n)).map(([token]) => token)
}

export function rangeOf(spec: string, asked: Date): Range | null {
  try {
    return resolveTime(spec, asked)
  } catch {
    return null
  }
}

const FIND = `
SELECT id, 'episode' AS kind, start_ts AS ts, end_ts AS te FROM episodes WHERE id = ANY($1::text[])
UNION ALL SELECT id, 'card', start_ts, end_ts FROM cards WHERE id = ANY($1::text[])
UNION ALL SELECT frame_id, 'capture', ts, ts FROM captures WHERE frame_id = ANY($1::text[])`

export async function checkCitations(
  reader: Query,
  claims: Claim[],
  range: Range | null,
  label: string,
): Promise<{ cited: Cited[]; dropped: string[] }> {
  const wanted = [...new Set(claims.map((c) => c.id))]
  const rows = wanted.length === 0 ? [] : await reader(FIND, [wanted])
  const from = range ? Date.parse(range.from) : -Infinity
  const to = range ? Date.parse(range.to) : Infinity
  const cited: Cited[] = []
  const dropped: string[] = []
  for (const id of wanted) {
    const row = rows.find((r) => String(r.id) === id)
    const start = row ? new Date(row.ts as Date | string).getTime() : Number.NaN
    const end = row ? new Date(row.te as Date | string).getTime() : Number.NaN
    if (!row) dropped.push(`${id}: no such row`)
    else if (!(start < to && end >= from)) dropped.push(`${id}: outside ${label}`)
    else cited.push({ id, kind: String(row.kind), ts: new Date(start).toISOString() })
  }
  return { cited, dropped }
}

const NOTE = /^(?:Coverage: |Removed \d+ citation\(s\)|Numbers not found in the tool output: )/

export function bodyOf(text: string): string {
  return text
    .split('\n\n')
    .filter((p) => !NOTE.test(p))
    .join('\n\n')
}

export type Draft = { text: string; coverage_note: string }

export function compose(draft: Draft, dropped: string[], unverified: string[]): string {
  const parts = [draft.text.trim()]
  if (draft.coverage_note.trim()) parts.push(`Coverage: ${draft.coverage_note.trim()}`)
  if (dropped.length > 0) {
    parts.push(`Removed ${dropped.length} citation(s) that could not be verified.`)
  }
  if (unverified.length > 0) {
    parts.push(`Numbers not found in the tool output: ${unverified.join(', ')}.`)
  }
  return parts.join('\n\n')
}

export async function checkAnswer(
  reader: Query,
  draft: Draft & { cited: Claim[] },
  range: { range: Range | null; label: string },
  sources: string[],
): Promise<Checked> {
  const { cited, dropped } = await checkCitations(reader, draft.cited, range.range, range.label)
  const unverified = unverifiedNumbers(draft.text, sources)
  return { cited, dropped, unverified, text: compose(draft, dropped, unverified) }
}
