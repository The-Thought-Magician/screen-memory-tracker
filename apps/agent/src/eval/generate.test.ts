import { dayBounds, upsertRows } from '@smt/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { memoryDb, type Seeded } from '../../test/pg.ts'
import { closedDays, generate, questionId } from './generate.ts'

const NOW = new Date('2026-12-18T10:00:00Z')
const built = { source_ids: [], prompt_version: 'v1', model: 'm', built_at: '2026-12-18T00:00:00Z' }

const ticks = (prefix: string, app: string, from: string, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    id: `${prefix}${i}`,
    ts: new Date(Date.parse(from) + i * 120_000).toISOString(),
    tz_offset_min: 330,
    state: 'active',
    idle_sec: 0,
    fg_monitor: 1,
    fg_app: app,
    fg_title: app,
    fg_url: null,
    changed: true,
    frame_ids: [],
  }))

const card = (id: string, start: string, end: string, title: string, fields = {}) => ({
  id,
  batch_id: 'b',
  start_ts: start,
  end_ts: end,
  category: 'Coding',
  title,
  summary: `${title} summary`,
  detail: '',
  apps: [],
  project_guess: null,
  frame_ids: [],
  ...built,
  ...fields,
})

let db: Seeded
beforeAll(async () => {
  db = await memoryDb(false)
  await upsertRows(db.q, 'ticks', [
    ...ticks('f', 'Figma.exe', '2026-12-15T05:00:00Z', 5),
    ...ticks('c2', 'Code.exe', '2026-12-16T05:00:00Z', 5),
    ...ticks('c3', 'Code.exe', '2026-12-17T05:00:00Z', 10),
    ...ticks('h3', 'Chrome.exe', '2026-12-17T06:00:00Z', 2),
    ...ticks('c4', 'Code.exe', '2026-12-18T05:00:00Z', 10),
  ])
  await upsertRows(db.q, 'cards', [
    card('a1', '2026-12-17T05:00:00Z', '2026-12-17T05:15:00Z', 'Write API'),
    card('a2', '2026-12-17T05:15:00Z', '2026-12-17T05:30:00Z', 'Review PR', { frame_ids: ['fx1'] }),
    card('m1', '2026-12-17T06:00:00Z', '2026-12-17T06:15:00Z', 'Standup', { category: 'Meeting' }),
    card('m2', '2026-12-17T06:15:00Z', '2026-12-17T06:30:00Z', 'Standup notes', {
      category: 'meeting',
      frame_ids: ['fx2'],
    }),
    card('m3', '2026-12-17T07:00:00Z', '2026-12-17T07:30:00Z', 'Retro', { category: 'Meeting' }),
    card('p1', '2026-12-16T05:00:00Z', '2026-12-16T05:30:00Z', 'Plan alpha', {
      project_guess: 'alpha',
    }),
    card('p2', '2026-12-16T05:30:00Z', '2026-12-16T06:00:00Z', 'More alpha', {
      project_guess: 'alpha',
    }),
    card('p3', '2026-12-18T05:00:00Z', '2026-12-18T05:30:00Z', 'Today alpha', {
      project_guess: 'alpha',
    }),
  ])
  await upsertRows(db.q, 'captures', [
    {
      frame_id: 'fx1',
      batch_id: 'b',
      ts: '2026-12-17T05:20:00Z',
      activity: 'a',
      apps: [],
      documents: [],
      urls: [],
      people: [],
      queries: [],
      action_items: [],
      promises: [],
      visible_text:
        'Kubernetes cluster migration TurboTax Blender dragon render Minecraft server Fortran compiler Lisbon trip budget spreadsheet dentist appointment Steam sale',
      retrieval_text: 'r',
      keywords: [],
      capture_quality: 'good',
      confidence: 0.9,
      source_ids: [],
      prompt_version: 'v1',
      model: 'm',
    },
  ])
})
afterAll(() => db.close())

type Row = {
  id: string
  text: string
  type: string
  asked_at: Date
  gold: Record<string, unknown>
  gold_kind: string
  source: string
  status: string
}

const stored = async () =>
  (await db.q('SELECT * FROM eval_questions ORDER BY id')) as unknown as Row[]
const ofType = (rows: Row[], type: string) => rows.filter((r) => r.type === type)

describe('generate', () => {
  it('writes accepted sql questions with a stable id', async () => {
    const made = await generate(db.q, NOW, { max: 150, days: 28 })
    const rows = await stored()
    expect(made.made).toBe(rows.length)
    expect(rows.length).toBeGreaterThan(8)
    for (const r of rows) {
      expect([r.source, r.status]).toEqual(['sql', 'accepted'])
      expect(r.id).toBe(
        questionId({ type: r.type as never, text: r.text, asked_at: r.asked_at.toISOString() }),
      )
    }
  })

  it('does not duplicate a question on a second run', async () => {
    const before = (await stored()).length
    await generate(db.q, NOW, { max: 150, days: 28 })
    expect((await stored()).length).toBe(before)
  })

  it('never asks about a day that is still open at the asked time', async () => {
    for (const r of await stored()) {
      expect(r.asked_at.getTime()).toBeLessThanOrEqual(NOW.getTime())
      const day = /\d{4}-\d{2}-\d{2}/.exec(r.text)?.[0]
      if (day)
        expect(r.asked_at.getTime()).toBeGreaterThanOrEqual(Date.parse(dayBounds(day, 330).to))
      expect(day).not.toBe('2026-12-18')
    }
  })

  it('closes a day two hours after it ends and skips the open one', () => {
    const closed = closedDays(['2026-12-17', '2026-12-18'], NOW)
    expect(closed).toEqual([{ day: '2026-12-17', asked: '2026-12-18T00:30:00.000Z' }])
  })

  it('takes the last app and project use from the raw rows, before the asked day', async () => {
    const rows = ofType(await stored(), 'last_time')
    const figma = rows.filter((r) => r.text === 'When did I last use Figma?')
    expect(figma.map((r) => r.gold)).toEqual([{ day: '2026-12-15' }, { day: '2026-12-15' }])
    const alpha = rows.filter((r) => r.text === 'When did I last work on alpha?')
    expect(alpha.map((r) => [r.gold, r.asked_at.toISOString()])).toEqual([
      [{ day: '2026-12-16' }, '2026-12-18T00:30:00.000Z'],
    ])
  })

  it('counts app and project minutes in the day', async () => {
    const rows = ofType(await stored(), 'duration')
    const text = (r: Row) => [r.text, r.gold]
    expect(rows.map(text)).toEqual(
      expect.arrayContaining([
        ['How many minutes did I spend in Figma on 2026-12-15?', { minutes: 10 }],
        ['How many minutes did I spend in Code on 2026-12-16?', { minutes: 10 }],
        ['How many minutes did I spend in Code on 2026-12-17?', { minutes: 20 }],
        ['How many minutes did I work on alpha on 2026-12-16?', { minutes: 60 }],
      ]),
    )
  })

  it('names the card that follows, with its frames as acceptable evidence', async () => {
    const all = ofType(await stored(), 'adjacency')
    expect(all.map((r) => r.gold)).toContainEqual({ ids: ['p2'], need: 1 })
    const rows = all.filter((r) => r.text.endsWith('on 2026-12-17?'))
    expect(rows).toHaveLength(1)
    const [row] = rows
    const expected: Record<string, string[]> = {
      'What did I do right after "Write API" on 2026-12-17?': ['a2', 'fx1'],
      'What did I do right after "Standup" on 2026-12-17?': ['m2', 'fx2'],
    }
    expect(row?.gold).toEqual({ ids: expected[row?.text ?? ''], need: 1 })
  })

  it('gives the position of the earlier of two cards', async () => {
    const [row] = ofType(await stored(), 'order')
    const starts: Record<string, string> = {
      'Write API': '05:00',
      'Review PR': '05:15',
      Standup: '06:00',
      'Standup notes': '06:15',
      Retro: '07:00',
    }
    const [one, two] = [...(row?.text.matchAll(/\((\d)\) "([^"]+)"/g) ?? [])].map((m) => m[2] ?? '')
    const first = (starts[one ?? ''] ?? '') < (starts[two ?? ''] ?? '') ? 1 : 2
    expect(row?.gold).toEqual({ value: first })
  })

  it('merges adjacent meeting cards into one meeting', async () => {
    const rows = ofType(await stored(), 'count')
    expect(rows.map((r) => [r.text, r.gold])).toEqual([
      ['How many meetings did I have on 2026-12-17?', { value: 2 }],
    ])
  })

  it('counts tracked minutes in a two hour window from the raw ticks', async () => {
    const rows = ofType(await stored(), 'tracking')
    expect(rows.length).toBeGreaterThan(0)
    for (const r of rows) {
      const m = /on (\S+) between (\d+):00 and (\d+):00 IST/.exec(r.text)
      const from = Date.parse(`${m?.[1]}T${m?.[2]}:00:00Z`) - 330 * 60_000
      const inside = (
        await db.q('SELECT ts FROM ticks WHERE ts >= $1 AND ts < $2 ORDER BY ts', [
          new Date(from).toISOString(),
          new Date(from + 7_200_000).toISOString(),
        ])
      ).map((t) => Date.parse(String(new Date(t.ts as Date).toISOString())))
      const tracked = inside.reduce(
        (n, ts, i) => n + Math.min(2, ((inside[i + 1] ?? Infinity) - ts) / 60_000),
        0,
      )
      expect(r.gold).toEqual({ minutes: tracked })
    }
  })

  it('asks about an app only on a day it was not used, never about something that appears', async () => {
    const rows = ofType(await stored(), 'abstain')
    expect(rows.length).toBeGreaterThan(0)
    for (const r of rows) {
      expect(r.gold_kind).toBe('abstain')
      expect(r.text).toMatch(/^What did I do in Figma on 2026-12-(16|17)\?$/)
    }
  })

  it('keeps each type to its share of the maximum', async () => {
    await db.q('DELETE FROM eval_questions')
    await generate(db.q, NOW, { max: 10, days: 28 })
    const rows = await stored()
    for (const type of new Set(rows.map((r) => r.type))) {
      expect(ofType(rows, type).length).toBeLessThanOrEqual(1)
    }
  })
})
