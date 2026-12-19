import type { Frame } from '@smt/db'
import { describe, expect, it } from 'vitest'
import { type Context, checkOutput } from './validate.ts'

const frame = (id: string, minute: number): Frame => ({
  id,
  tick_id: 't',
  ts: new Date(Date.parse('2026-12-19T06:15:00Z') + minute * 60_000).toISOString(),
  monitor: 1,
  focused: true,
  width: 1,
  height: 1,
  path: 'p',
  sha1: 'x',
})

const ctx: Context = {
  batch_id: 'b-2026-12-19T06:15Z',
  from_ts: '2026-12-19T06:15:00.000Z',
  to_ts: '2026-12-19T06:30:00.000Z',
  shown: [
    { label: 'f1', frame: frame('u1', 1) },
    { label: 'f2', frame: frame('u2', 9) },
  ],
  fresh: false,
  model: 'claude-sonnet-5-5',
  built_at: '2026-12-19T06:31:00.000Z',
}

const card = (start_min: number, end_min: number, extra: object = {}) => ({
  start_min,
  end_min,
  category: 'Coding',
  title: 'Fixing the parser',
  summary: 's',
  detail: 'd',
  apps: ['Code'],
  project_guess: null,
  ...extra,
})

const entry = (frameLabel: string, extra: object = {}) => ({
  frame: frameLabel,
  activity: 'Editing',
  apps: ['Code'],
  documents: ['main.ts'],
  urls: [],
  people: ['Asha'],
  queries: [],
  action_items: [],
  promises: [],
  visible_text: 'const x = 1',
  retrieval_text: 'Saturday 19 December 2026, 11:46 IST: editing main.ts.',
  keywords: ['main.ts'],
  capture_quality: 'good',
  confidence: 0.9,
  ...extra,
})

const frames = [entry('f1'), entry('f2')]

describe('checkOutput', () => {
  it('accepts a clean answer and turns offsets and frame labels into UTC timestamps', () => {
    const out = checkOutput({ cards: [card(0, 8), card(8, 15)], frames }, ctx)
    expect(out.errors).toEqual([])
    expect(out.retry).toBe(false)
    expect(out.cards.map((c) => [c.id, c.start_ts, c.end_ts, c.frame_ids])).toEqual([
      ['b-2026-12-19T06:15Z-c1', '2026-12-19T06:15:00.000Z', '2026-12-19T06:23:00.000Z', ['u1']],
      ['b-2026-12-19T06:15Z-c2', '2026-12-19T06:23:00.000Z', '2026-12-19T06:30:00.000Z', ['u2']],
    ])
    expect(out.captures.map((c) => [c.frame_id, c.ts, c.batch_id])).toEqual([
      ['u1', '2026-12-19T06:16:00.000Z', 'b-2026-12-19T06:15Z'],
      ['u2', '2026-12-19T06:24:00.000Z', 'b-2026-12-19T06:15Z'],
    ])
    expect(out.cards[0]).toMatchObject({ prompt_version: 'card-v1', model: 'claude-sonnet-5-5' })
  })

  it('clips cards to the window and reports it without asking for a retry', () => {
    const out = checkOutput({ cards: [card(-3, 20)], frames }, ctx)
    expect(out.cards).toHaveLength(1)
    expect(out.cards[0]?.start_ts).toBe('2026-12-19T06:15:00.000Z')
    expect(out.cards[0]?.end_ts).toBe('2026-12-19T06:30:00.000Z')
    expect(out.errors[0]).toContain('clipped to 0-15')
    expect(out.retry).toBe(false)
  })

  it('orders cards and trims overlaps', () => {
    const out = checkOutput({ cards: [card(7, 15), card(0, 9)], frames }, ctx)
    expect(out.cards.map((c) => [c.start_ts.slice(14, 16), c.end_ts.slice(14, 16)])).toEqual([
      ['15', '24'],
      ['24', '30'],
    ])
  })

  it('drops cards under 2 minutes and non-whole minutes', () => {
    const out = checkOutput({ cards: [card(0, 1), card(2.5, 6), card(4, 12)], frames }, ctx)
    expect(out.cards.map((c) => c.id)).toEqual(['b-2026-12-19T06:15Z-c1'])
    expect(out.errors.join('\n')).toContain('shorter than 2 minutes')
    expect(out.errors.join('\n')).toContain('whole minutes')
  })

  it('asks for a retry when no card is left', () => {
    const out = checkOutput({ cards: [card(0, 1)], frames }, ctx)
    expect(out.retry).toBe(true)
    expect(out.errors).toContain('no valid card is left')
  })

  it('drops frame entries that were not sent and repeats, and asks for a retry on a missing one', () => {
    const out = checkOutput(
      { cards: [card(0, 15)], frames: [entry('f1'), entry('f1'), entry('f9')] },
      ctx,
    )
    expect(out.captures.map((c) => c.frame_id)).toEqual(['u1'])
    expect(out.errors).toContain('frames: "f9" was not sent, entry dropped')
    expect(out.errors).toContain('frames: "f1" appears twice, second entry dropped')
    expect(out.errors).toContain('frames: no entry for f2')
    expect(out.retry).toBe(true)
  })

  it('requires exactly one card in a fresh segment', () => {
    const two = checkOutput({ cards: [card(0, 8), card(8, 15)], frames }, { ...ctx, fresh: true })
    expect(two.retry).toBe(true)
    const one = checkOutput({ cards: [card(0, 15)], frames }, { ...ctx, fresh: true })
    expect(one.retry).toBe(false)
  })

  it('normalises capture fields: caps visible text, clamps confidence, checks promises and quality', () => {
    const odd = entry('f1', {
      visible_text: 'x'.repeat(2000),
      confidence: 7,
      capture_quality: 'great',
      promises: [
        {
          text: 'send the deck',
          direction: 'i_owe',
          counterparty: 'Asha',
          due_text: 'Friday',
          quote: 'I will send the deck',
        },
        {
          text: 'no quote',
          direction: 'owed_to_me',
          counterparty: null,
          due_text: null,
          quote: '',
        },
        {
          text: 'they reply',
          direction: 'owed_to_me',
          counterparty: 3,
          due_text: null,
          quote: 'will reply',
        },
      ],
    })
    const out = checkOutput(
      {
        cards: [card(0, 15)],
        frames: [odd, entry('f2', { confidence: -1, capture_quality: 'junk' })],
      },
      ctx,
    )
    const [a, b] = out.captures
    expect(a?.visible_text).toHaveLength(1500)
    expect(a?.confidence).toBe(1)
    expect(a?.capture_quality).toBe('partial')
    expect(a?.promises).toEqual([
      {
        text: 'send the deck',
        direction: 'i_owe',
        counterparty: 'Asha',
        due_text: 'Friday',
        quote: 'I will send the deck',
      },
      {
        text: 'they reply',
        direction: 'owed_to_me',
        counterparty: null,
        due_text: null,
        quote: 'will reply',
      },
    ])
    expect(b).toMatchObject({ confidence: 0, capture_quality: 'junk' })
  })

  it('replaces an unknown category with Other and tolerates a missing project', () => {
    const out = checkOutput(
      { cards: [card(0, 15, { category: 'Gaming', project_guess: 'Atlas' })], frames },
      ctx,
    )
    expect(out.cards[0]).toMatchObject({ category: 'Other', project_guess: 'Atlas' })
  })

  it('rejects an answer that is not an object', () => {
    expect(checkOutput('nope', ctx)).toMatchObject({ retry: true, cards: [], captures: [] })
    expect(checkOutput({ cards: 'x', frames: null }, ctx).retry).toBe(true)
  })
})
