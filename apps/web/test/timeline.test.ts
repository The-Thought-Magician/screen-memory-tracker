import { migrate, type Query } from '@smt/db'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { memoryDb } from '../../../packages/db/test/pg.ts'
import { clock, isDay, iso, shiftDay } from '../src/clock.ts'
import {
  arrange,
  type Block,
  covers,
  findGaps,
  type Gap,
  loadDay,
  minutes,
  type TickPoint,
  today,
} from '../src/timeline.ts'
import { addCard, addEpisode, addTick } from './seed.ts'

const FROM = '2026-12-15T22:30:00.000Z'
const TO = '2026-12-16T22:30:00.000Z'
const at = (hhmm: string) => `2026-12-16T${hhmm}:00.000Z`
const tick = (hhmm: string, state: TickPoint['state'] = 'active'): TickPoint => ({
  ts: at(hhmm),
  state,
})

describe('findGaps', () => {
  it('merges consecutive idle ticks into one gap', () => {
    const gaps = findGaps(
      [
        tick('01:00'),
        tick('01:02', 'idle'),
        tick('01:04', 'idle'),
        tick('01:06', 'idle'),
        tick('01:08'),
      ],
      [],
      FROM,
      TO,
    )
    expect(gaps).toEqual([{ kind: 'gap', reason: 'idle', start: at('01:02'), end: at('01:08') }])
  })

  it('keeps different states apart and drops a single short tick', () => {
    const gaps = findGaps(
      [tick('01:00', 'locked'), tick('01:02', 'locked'), tick('01:04', 'paused'), tick('01:06')],
      [],
      FROM,
      TO,
    )
    expect(gaps.map((g) => g.reason)).toEqual(['locked'])
  })

  it('reports missing ticks, labelled by coverage', () => {
    const gaps = findGaps(
      [tick('01:00'), tick('02:00'), tick('03:00'), tick('04:00')],
      [
        { from: at('01:30'), to: at('02:01'), kind: 'asleep' },
        { from: at('03:00'), to: null, kind: 'agent_down' },
      ],
      FROM,
      TO,
    )
    expect(gaps.map((g) => [g.reason, g.start, g.end])).toEqual([
      ['asleep', at('01:02'), at('02:00')],
      ['no ticks', at('02:02'), at('03:00')],
      ['agent down', at('03:02'), at('04:00')],
    ])
  })

  it('does not report a missing-tick gap when ticks drift by under a minute', () => {
    const gaps = findGaps(
      [
        { ts: '2026-12-16T01:00:00.000Z', state: 'active' },
        { ts: '2026-12-16T01:02:40.000Z', state: 'active' },
      ],
      [],
      FROM,
      TO,
    )
    expect(gaps).toEqual([])
  })

  it('marks the whole window when there are no ticks, and clips to the window end', () => {
    expect(findGaps([], [], FROM, TO)).toEqual([
      { kind: 'gap', reason: 'no ticks', start: FROM, end: TO },
    ])
    const last = findGaps(
      [tick('22:25', 'idle'), tick('22:27', 'idle'), tick('22:29', 'idle')],
      [],
      FROM,
      TO,
    )
    expect(last.at(-1)?.end).toBe(at('22:30'))
  })
})

describe('arrange and covers', () => {
  const block = (id: string, s: string, e: string): Block => ({
    kind: 'card',
    id,
    title: id,
    category: 'Work',
    summary: '',
    start: at(s),
    end: at(e),
    frame_id: null,
  })
  const gap: Gap = { kind: 'gap', reason: 'idle', start: at('01:30'), end: at('01:40') }

  it('orders blocks and gaps by start, blocks first on a tie', () => {
    const out = arrange([block('b', '02:00', '03:00'), block('a', '01:00', '01:30')], [gap])
    expect(out.map((i) => (i.kind === 'gap' ? 'gap' : i.id))).toEqual(['a', 'gap', 'b'])
    const tie = arrange([block('x', '01:30', '02:00')], [gap])
    expect(tie[0]?.kind).toBe('card')
  })

  it('covers a time from start up to, not including, end', () => {
    const b = block('a', '01:00', '01:30')
    expect(covers(b, at('01:00'))).toBe(true)
    expect(covers(b, at('01:29'))).toBe(true)
    expect(covers(b, at('01:30'))).toBe(false)
  })
})

describe('clock', () => {
  it('formats local clock time, shifts days and validates days', () => {
    expect(clock('2026-12-15T22:30:00.000Z', 330)).toBe('04:00')
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01')
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28')
    expect(isDay('2026-12-16')).toBe(true)
    expect(isDay('2026-13-16')).toBe(false)
    expect(isDay('16-12-2026')).toBe(false)
    expect(iso(new Date('2026-12-16T00:00:00Z'))).toBe('2026-12-16T00:00:00.000Z')
    expect(iso('2026-12-16T00:00:00Z')).toBe('2026-12-16T00:00:00.000Z')
  })

  it('names the logical day and measures minutes', () => {
    expect(today(new Date('2026-12-16T22:29:00Z'))).toBe('2026-12-16')
    expect(today(new Date('2026-12-16T22:30:00Z'))).toBe('2026-12-17')
    expect(minutes(at('01:00'), at('01:45'))).toBe(45)
  })
})

describe('loadDay', () => {
  let q: Query
  let close: () => Promise<void>

  beforeAll(async () => {
    ;({ q, close } = await memoryDb())
    await migrate(q)
    await addTick(q, 't1', '2026-12-16T05:00:00Z', 'active')
    await addTick(q, 't2', '2026-12-16T05:02:00Z', 'idle')
    await addTick(q, 't3', '2026-12-16T05:04:00Z', 'idle')
    await addTick(q, 't4', '2026-12-16T05:06:00Z', 'active')
    await addCard(
      q,
      'c1',
      '2026-12-16T05:00:00Z',
      '2026-12-16T05:30:00Z',
      'Coding',
      'Write tests',
      ['f1', 'f2'],
    )
    await addCard(q, 'c2', '2026-12-15T22:00:00Z', '2026-12-15T22:40:00Z', 'Work', 'Night shift')
    await addCard(q, 'c3', '2026-12-17T05:00:00Z', '2026-12-17T05:30:00Z', 'Work', 'Other day')
  })
  afterAll(() => close())

  it('lists cards overlapping the day, with gaps, using the default IST offset', async () => {
    const view = await loadDay(q, '2026-12-16')
    expect(view.source).toBe('cards')
    expect(view.offset).toBe(330)
    expect(view.from).toBe(FROM)
    expect(view.to).toBe(TO)
    expect(view.items.map((i) => (i.kind === 'gap' ? i.reason : i.title))).toEqual([
      'Night shift',
      'Write tests',
      'idle',
    ])
    const card = view.items.find((i) => i.kind === 'card' && i.id === 'c1')
    expect(card && 'frame_id' in card ? card.frame_id : null).toBe('f1')
  })

  it('reads the offset from the ticks', async () => {
    await addTick(q, 'tz', '2026-12-18T05:00:00Z', 'active', 'x', 60)
    const view = await loadDay(q, '2026-12-18')
    expect(view.offset).toBe(60)
    expect(view.from).toBe('2026-12-18T03:00:00.000Z')
  })

  it('switches to episodes once the day has any', async () => {
    await addEpisode(q, 'e1', '2026-12-16T06:00:00Z', '2026-12-16T07:00:00Z', 'Build the page', [
      'cap1',
    ])
    const view = await loadDay(q, '2026-12-16')
    expect(view.source).toBe('episodes')
    const blocks = view.items.filter((i) => i.kind !== 'gap')
    expect(blocks.map((b) => b.kind === 'episode' && [b.id, b.frame_id])).toEqual([['e1', 'cap1']])
    expect((await loadDay(q, '2026-12-17')).source).toBe('cards')
  })

  it('shows one no-ticks gap for a day with no data', async () => {
    const view = await loadDay(q, '2026-11-01')
    expect(view.items).toHaveLength(1)
    expect(view.items[0]).toMatchObject({ kind: 'gap', reason: 'no ticks' })
  })
})
