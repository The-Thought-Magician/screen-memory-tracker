import { createHash } from 'node:crypto'
import type { Commitment, CommitmentEvent, Tick } from '@smt/db'
import { dayBounds, logicalDay } from '@smt/db'
import type { Seen } from './read.ts'
import { MODEL, PROMPT_VERSION } from './rules.ts'
import { addDays, isRealDay, mondayOf, offsetAt, weekday } from './when.ts'

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const WEEKDAY_RE =
  /^(?:(this|next) )?(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)\b/
const TODAY_RE = /^(?:eod|cob|today|tonight|end of (?:the )?day|close of business)\b/

function dueDay(phrase: string, today: string): string | null {
  const iso = /^\d{4}-\d{2}-\d{2}\b/.exec(phrase)?.[0]
  if (iso) return isRealDay(iso) ? iso : null
  if (TODAY_RE.test(phrase)) return today
  if (phrase.startsWith('day after tomorrow')) return addDays(today, 2)
  if (phrase.startsWith('tomorrow')) return addDays(today, 1)
  const m = WEEKDAY_RE.exec(phrase)
  if (!m) return null
  const target = DAYS.indexOf((m[2] ?? '').slice(0, 3))
  const ahead = (target - weekday(today) + 7) % 7
  if (m[1] === 'this') return addDays(today, ahead)
  const strict = addDays(today, ahead === 0 ? 7 : ahead)
  return m[1] === 'next' && mondayOf(strict) === mondayOf(today) ? addDays(strict, 7) : strict
}

// The deadline is the end of the logical day the phrase names; a bare weekday
// names its next occurrence after the capture's day, so "Friday" said on a Friday is a week away.
export function parseDue(
  dueText: string | null,
  captureTs: string,
  offsetMin: number,
): string | null {
  if (!dueText) return null
  const phrase = dueText
    .toLowerCase()
    .replace(/[.,!]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:by|on|before|until|due)\s+/, '')
  const day = dueDay(phrase, logicalDay(captureTs, offsetMin))
  return day ? dayBounds(day, offsetMin).to : null
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

export type Promised = { commitments: Commitment[]; events: CommitmentEvent[] }

export function extractCommitments(
  captures: readonly Seen[],
  ticks: readonly Tick[],
  builtAt: string,
): Promised {
  const commitments = new Map<string, Commitment>()
  const events: CommitmentEvent[] = []
  for (const c of [...captures].sort((a, b) => a.ts.localeCompare(b.ts))) {
    const offset = offsetAt(ticks, c.ts)
    for (const p of c.promises) {
      const text = p.text.trim()
      if (norm(text) === '') continue
      const counterparty = p.counterparty?.trim() || null
      const key = [norm(text), norm(counterparty ?? ''), logicalDay(c.ts, offset)].join('|')
      const id = `cm-${createHash('sha1').update(key).digest('hex').slice(0, 16)}`
      if (commitments.has(id)) continue
      commitments.set(id, {
        id,
        text,
        direction: p.direction,
        counterparty,
        due_text: p.due_text,
        due_ts: parseDue(p.due_text, c.ts, offset),
        quote: p.quote,
        capture_id: c.frame_id,
        status: 'open',
        created_ts: c.ts,
        source_ids: [c.frame_id],
        prompt_version: PROMPT_VERSION,
        model: MODEL,
        built_at: builtAt,
      })
      events.push({
        id: `${id}:opened`,
        commitment_id: id,
        ts: c.ts,
        kind: 'opened',
        evidence_capture_id: c.frame_id,
        by: 'rule',
      })
    }
  }
  return { commitments: [...commitments.values()], events }
}
