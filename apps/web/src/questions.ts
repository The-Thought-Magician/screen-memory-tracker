import type { Query } from '@smt/db'
import { logicalDay } from '@smt/db/time'
import type { Answer, Cited } from '@smt/relay'
import { iso } from './clock.ts'
import { DEFAULT_OFFSET_MIN } from './timeline.ts'

export const MAX_QUESTION_CHARS = 2000

export async function createQuestion(
  q: Query,
  id: string,
  text: string,
  askedAt: string,
): Promise<void> {
  await q('INSERT INTO questions (id, asked_at, text) VALUES ($1, $2, $3)', [id, askedAt, text])
}

export async function questionExists(q: Query, id: string): Promise<boolean> {
  return (await q('SELECT 1 FROM questions WHERE id = $1', [id])).length === 1
}

export async function resolveCited(q: Query, ids: string[]): Promise<Cited[]> {
  if (ids.length === 0) return []
  const rows = await q(
    `SELECT id, 'card' AS kind, start_ts AS ts FROM cards WHERE id = ANY($1::text[])
     UNION ALL SELECT id, 'episode', start_ts FROM episodes WHERE id = ANY($1::text[])
     UNION ALL SELECT frame_id, 'capture', ts FROM captures WHERE frame_id = ANY($1::text[])`,
    [ids],
  )
  const found = new Map(rows.map((r) => [String(r.id), { kind: String(r.kind), ts: iso(r.ts) }]))
  return ids.flatMap((id) => {
    const hit = found.get(id)
    return hit ? [{ id, ...hit }] : []
  })
}

export async function storedAnswer(q: Query, questionId: string): Promise<Answer | null> {
  const rows = await q(
    'SELECT text, cited_ids FROM answers WHERE question_id = $1 ORDER BY answered_at DESC LIMIT 1',
    [questionId],
  )
  const row = rows[0]
  if (!row) return null
  return {
    status: 'done',
    text: String(row.text),
    cited: await resolveCited(q, row.cited_ids as string[]),
    error: null,
  }
}

export type AnswerView = Omit<Answer, 'cited'> & { cited: (Cited & { day: string | null })[] }

export function answerView(a: Answer): AnswerView {
  return {
    ...a,
    cited: a.cited.map((c) => ({
      ...c,
      day: Number.isNaN(Date.parse(c.ts)) ? null : logicalDay(iso(c.ts), DEFAULT_OFFSET_MIN),
    })),
  }
}
