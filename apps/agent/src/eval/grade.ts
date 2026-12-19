import type { EvalQuestion } from '@smt/db'
import { logicalDay } from '@smt/db/time'
import { IST_MIN } from '../mcp/timespec.ts'

export const TOLERANCE = 0.1
export const MINUTES_SLACK = 10

export type Graded = { score: number; correct: boolean }
export type Given = { body: string; cited: ReadonlySet<string> }

const WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
  'twenty',
]
const DATE = /\d{4}-\d{2}-\d{2}/g
const CLOCK = /\b\d{1,2}:\d{2}(?::\d{2})?\b/g
const NUMBER = new RegExp(`\\d+(?:,\\d{3})*(?:\\.\\d+)?|\\b(?:${WORDS.join('|')})\\b`, 'gi')
const DURATION =
  /(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)(?![a-z])(?:\s*(?:and\s*)?(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|m)(?![a-z]))?|(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|m)(?![a-z])/gi
const STAMP = /(\d{4}-\d{2}-\d{2})(?:[ T,]+(?:at\s+)?(\d{2}):(\d{2}))?/g
const NOT_FOUND =
  /not found in memory|no (?:record|evidence|trace|sign|mention)s?\b|nothing (?:in|on|about|recorded)|(?:could not|couldn't|did not|didn't|cannot|can't|unable to) (?:find|see|locate)|never (?:appear|appeared|seen|saw|used|opened)|there (?:is|was) no\b|not (?:in|on) (?:the |your )?(?:memory|screen)|(?:did not|didn't|never) (?:use|open|work|have|do|touch)|no (?:activity|use of)\b/i

export function firstNumber(text: string): number | null {
  const hit = text.replace(DATE, ' ').replace(CLOCK, ' ').match(NUMBER)?.[0]
  if (hit === undefined) return null
  const word = WORDS.indexOf(hit.toLowerCase())
  return word >= 0 ? word : Number(hit.replaceAll(',', ''))
}

export function minutesIn(text: string): number[] {
  const bare = text.replace(DATE, ' ').replace(CLOCK, ' ')
  return [...bare.matchAll(DURATION)].map((m) =>
    m[1] === undefined ? Number(m[3]) : Number(m[1]) * 60 + Number(m[2] ?? 0),
  )
}

export function daysIn(text: string): string[] {
  return [...text.matchAll(STAMP)].flatMap((hit) => {
    if (!hit[1]) return []
    if (hit[2] === undefined || hit[3] === undefined) return [hit[1]]
    const wall = Date.parse(`${hit[1]}T${hit[2]}:${hit[3]}:00Z`)
    return [logicalDay(new Date(wall - IST_MIN * 60_000).toISOString(), IST_MIN)]
  })
}

export function abstained(text: string): boolean {
  return NOT_FOUND.test(text)
}

const within = (n: number, gold: number) =>
  gold === 0 ? n === 0 : Math.abs(n - gold) <= Math.abs(gold) * TOLERANCE

const result = (correct: boolean, score = correct ? 1 : 0): Graded => ({ score, correct })

export function grade(q: EvalQuestion, given: Given): Graded | null {
  switch (q.gold_kind) {
    case 'number': {
      const n = firstNumber(given.body)
      return result(n !== null && within(n, q.gold.value))
    }
    case 'minutes':
      return result(
        minutesIn(given.body).some((m) => Math.abs(m - q.gold.minutes) <= MINUTES_SLACK),
      )
    case 'date': {
      const asked = logicalDay(q.asked_at, IST_MIN)
      return result(daysIn(given.body).find((day) => day !== asked) === q.gold.day)
    }
    case 'ids': {
      const hits = q.gold.ids.filter((id) => given.cited.has(id)).length
      return result(hits >= q.gold.need, Math.min(1, hits / q.gold.need))
    }
    case 'abstain':
      return result(abstained(given.body))
    case 'text':
      return null
  }
}
