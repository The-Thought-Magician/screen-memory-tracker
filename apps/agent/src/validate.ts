import type { Capture, Card, CommitmentCandidate } from '@smt/db'
import { CATEGORIES, PROMPT_VERSION, type Shown } from './prompts/card.ts'

export const MIN_CARD_MIN = 2
export const TEXT_CAP = 1500
const QUALITY = ['good', 'partial', 'junk'] as const

export type Checked = {
  cards: Card[]
  captures: Capture[]
  errors: string[]
  retry: boolean
}

export type Context = {
  batch_id: string
  from_ts: string
  to_ts: string
  shown: Shown[]
  fresh: boolean
  model: string
  built_at: string
}

type Raw = Record<string, unknown>

const isRaw = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback)
const strs = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
const list = (v: unknown): Raw[] => (Array.isArray(v) ? v.filter(isRaw) : [])

function promises(v: unknown): CommitmentCandidate[] {
  return list(v)
    .filter((p) => str(p.quote).trim() !== '' && str(p.text).trim() !== '')
    .map((p) => ({
      text: str(p.text),
      direction: p.direction === 'owed_to_me' ? 'owed_to_me' : 'i_owe',
      counterparty: typeof p.counterparty === 'string' ? p.counterparty : null,
      due_text: typeof p.due_text === 'string' ? p.due_text : null,
      quote: str(p.quote),
    }))
}

function checkCards(raw: Raw[], ctx: Context, errors: string[]): Card[] {
  const windowMin = Math.round((Date.parse(ctx.to_ts) - Date.parse(ctx.from_ts)) / 60_000)
  const fromMs = Date.parse(ctx.from_ts)
  const ordered = raw
    .map((c, i) => ({ c, i }))
    .filter(({ c, i }) => {
      const whole = Number.isInteger(c.start_min) && Number.isInteger(c.end_min)
      if (!whole) errors.push(`card ${i + 1}: start_min and end_min must be whole minutes`)
      return whole
    })
    .sort((a, b) => (a.c.start_min as number) - (b.c.start_min as number))
  const cards: Card[] = []
  let cursor = 0
  for (const { c, i } of ordered) {
    const start = Math.max(c.start_min as number, cursor, 0)
    const end = Math.min(c.end_min as number, windowMin)
    if (start !== c.start_min || end !== c.end_min) {
      errors.push(
        `card ${i + 1}: ${c.start_min}-${c.end_min} was clipped to ${start}-${end} (window is 0-${windowMin}, cards must not overlap)`,
      )
    }
    if (end - start < MIN_CARD_MIN) {
      errors.push(`card ${i + 1}: dropped, shorter than ${MIN_CARD_MIN} minutes after clipping`)
      continue
    }
    const startTs = new Date(fromMs + start * 60_000).toISOString()
    const endTs = new Date(fromMs + end * 60_000).toISOString()
    const category = str(c.category)
    cards.push({
      id: `${ctx.batch_id}-c${cards.length + 1}`,
      batch_id: ctx.batch_id,
      start_ts: startTs,
      end_ts: endTs,
      category: (CATEGORIES as readonly string[]).includes(category) ? category : 'Other',
      title: str(c.title).trim(),
      summary: str(c.summary).trim(),
      detail: str(c.detail).trim(),
      apps: strs(c.apps),
      project_guess: typeof c.project_guess === 'string' ? c.project_guess : null,
      frame_ids: ctx.shown
        .filter((s) => s.frame.ts >= startTs && s.frame.ts < endTs)
        .map((s) => s.frame.id),
      prompt_version: PROMPT_VERSION,
      model: ctx.model,
      built_at: ctx.built_at,
    })
    cursor = end
  }
  return cards
}

function checkFrames(raw: Raw[], ctx: Context, errors: string[]): Capture[] {
  const known = new Map(ctx.shown.map((s) => [s.label, s.frame]))
  const seen = new Set<string>()
  const captures: Capture[] = []
  for (const f of raw) {
    const label = str(f.frame)
    const frame = known.get(label)
    if (!frame) {
      errors.push(`frames: "${label}" was not sent, entry dropped`)
      continue
    }
    if (seen.has(label)) {
      errors.push(`frames: "${label}" appears twice, second entry dropped`)
      continue
    }
    seen.add(label)
    const quality = str(f.capture_quality)
    const confidence = typeof f.confidence === 'number' ? f.confidence : 0
    captures.push({
      frame_id: frame.id,
      batch_id: ctx.batch_id,
      ts: frame.ts,
      activity: str(f.activity).trim(),
      apps: strs(f.apps),
      documents: strs(f.documents),
      urls: strs(f.urls),
      people: strs(f.people),
      queries: strs(f.queries),
      action_items: strs(f.action_items),
      promises: promises(f.promises),
      visible_text: str(f.visible_text).slice(0, TEXT_CAP),
      retrieval_text: str(f.retrieval_text).trim(),
      keywords: strs(f.keywords),
      capture_quality: (QUALITY as readonly string[]).includes(quality)
        ? (quality as Capture['capture_quality'])
        : 'partial',
      confidence: Math.min(1, Math.max(0, confidence)),
    })
  }
  for (const label of known.keys()) {
    if (!seen.has(label)) errors.push(`frames: no entry for ${label}`)
  }
  return captures
}

// Clips and drops what fails; asks for a retry only when nothing usable is left,
// a sent frame has no entry, or a fresh segment does not have exactly one card.
export function checkOutput(output: unknown, ctx: Context): Checked {
  const errors: string[] = []
  if (!isRaw(output)) {
    return { cards: [], captures: [], errors: ['the answer is not a JSON object'], retry: true }
  }
  const cards = checkCards(list(output.cards), ctx, errors)
  const captures = checkFrames(list(output.frames), ctx, errors)
  if (cards.length === 0) errors.push('no valid card is left')
  if (ctx.fresh && cards.length > 1) errors.push('fresh segment: return exactly one card')
  const retry =
    cards.length === 0 || captures.length < ctx.shown.length || (ctx.fresh && cards.length !== 1)
  return { cards, captures, errors, retry }
}
