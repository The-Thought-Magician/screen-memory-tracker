import { describe, expect, it } from 'vitest'
import { segment } from '../src/segment.ts'
import { capture, card, ist, tick, ticks } from './seed.ts'

const DAY = '2026-12-16'
const run = (t: ReturnType<typeof ticks>, extra: Partial<Parameters<typeof segment>[0]> = {}) =>
  segment({ ticks: t, cards: [], captures: [], projectOf: new Map(), builtAt: 'now', ...extra })

const slack = { fg_app: 'slack.exe', fg_title: 'general - Slack' }

describe('segment', () => {
  it('keeps one episode across a one-tick A to B to A detour and counts it as an interruption', () => {
    const t = [
      ...ticks(DAY, '10:00', 3),
      ...ticks(DAY, '10:06', 1, slack, 'x'),
      ...ticks(DAY, '10:08', 3, {}, 'y'),
    ]
    const eps = run(t)
    expect(eps).toHaveLength(1)
    expect(eps[0]?.interruptions).toBe(1)
    expect(eps[0]?.active_min).toBe(14)
    expect(eps[0]?.wall_min).toBe(14)
  })

  it('cuts when the detour lasts two ticks', () => {
    const t = [
      ...ticks(DAY, '10:00', 3),
      ...ticks(DAY, '10:06', 2, slack, 'x'),
      ...ticks(DAY, '10:10', 3, {}, 'y'),
    ]
    expect(run(t).map((e) => e.interruptions)).toEqual([0, 0, 0])
  })

  it('closes an episode after 3 idle ticks and keeps it open after 2', () => {
    const idle = { state: 'idle' as const }
    const three = [
      ...ticks(DAY, '10:00', 3),
      ...ticks(DAY, '10:06', 3, idle, 'i'),
      ...ticks(DAY, '10:12', 3, {}, 'y'),
    ]
    expect(run(three)).toHaveLength(2)
    const two = [
      ...ticks(DAY, '10:00', 3),
      ...ticks(DAY, '10:06', 2, idle, 'i'),
      ...ticks(DAY, '10:10', 3, {}, 'y'),
    ]
    const eps = run(two)
    expect(eps).toHaveLength(1)
    expect(eps[0]?.active_min).toBe(12)
    expect(eps[0]?.wall_min).toBe(16)
  })

  it('closes an episode over a gap where the agent wrote no ticks', () => {
    const t = [...ticks(DAY, '10:00', 3), ...ticks(DAY, '10:30', 3, {}, 'y')]
    expect(run(t)).toHaveLength(2)
  })

  it('splits an episode at the 04:00 IST logical-day boundary', () => {
    const eps = run(ticks(DAY, '03:50', 10))
    expect(eps).toHaveLength(2)
    expect(eps[0]?.end_ts).toBe(ist(DAY, '04:00'))
    expect(eps[1]?.start_ts).toBe(ist(DAY, '04:00'))
    expect(eps[0]?.active_min).toBe(10)
  })

  it('cuts where the card category or project changes and joins ticks of the same card', () => {
    const cards = [
      card('c1', ist(DAY, '10:00'), ist(DAY, '10:10')),
      card('c2', ist(DAY, '10:10'), ist(DAY, '10:20'), { category: 'Meeting', title: 'Standup' }),
      card('c3', ist(DAY, '10:20'), ist(DAY, '10:30')),
    ]
    const projectOf = new Map([
      ['c1', 'p1'],
      ['c2', null],
      ['c3', 'p2'],
    ])
    const eps = run(ticks(DAY, '10:00', 15), { cards, projectOf })
    expect(eps.map((e) => [e.kind, e.project_id])).toEqual([
      ['focus', 'p1'],
      ['meeting', null],
      ['focus', 'p2'],
    ])
    expect(eps[0]?.source_ids).toEqual(['c1'])
    expect(eps[1]?.title).toBe('Standup')
  })

  it('joins neighbouring cards with the same category and project when the app is the same', () => {
    const cards = [
      card('c1', ist(DAY, '10:00'), ist(DAY, '10:10')),
      card('c2', ist(DAY, '10:10'), ist(DAY, '10:20'), { title: 'Testing the segmenter' }),
    ]
    const eps = run(ticks(DAY, '10:00', 10), { cards })
    expect(eps).toHaveLength(1)
    expect(eps[0]?.source_ids).toEqual(['c1', 'c2'])
  })

  it('cuts neighbouring cards of one category when the app and window title differ', () => {
    const cards = [
      card('c1', ist(DAY, '10:00'), ist(DAY, '10:10')),
      card('c2', ist(DAY, '10:10'), ist(DAY, '10:20')),
    ]
    const t = [
      ...ticks(DAY, '10:00', 5),
      ...ticks(DAY, '10:10', 5, { fg_app: 'wt.exe', fg_title: 'bash' }, 'y'),
    ]
    expect(run(t, { cards })).toHaveLength(2)
  })

  it('writes a dated retrieval text, capture ids and a title from the dominant card', () => {
    const cards = [card('c1', ist(DAY, '10:00'), ist(DAY, '10:20'))]
    const caps = [capture('f1', ist(DAY, '10:04')), capture('f2', ist(DAY, '10:40'))]
    const [ep] = run(ticks(DAY, '10:00', 10), { cards, captures: caps })
    expect(ep?.capture_ids).toEqual(['f1'])
    expect(ep?.title).toBe('Writing the segmenter')
    expect(
      ep?.retrieval_text.startsWith('Wednesday 16 December 2026, 10:00 to 10:20 IST: Coding'),
    ).toBe(true)
    expect(ep?.key).toBe('Coding|none|code')
  })

  it('names an episode from the window when no card covers it', () => {
    const [ep] = run(ticks(DAY, '10:00', 2))
    expect(ep?.title).toBe('Code: segment.ts - memory')
    expect(ep?.kind).toBe('other')
    expect(ep?.source_ids).toEqual([])
  })

  it('titles an untitled, appless tick as unanalysed activity', () => {
    const [ep] = run([tick('t1', ist(DAY, '10:00'), { fg_app: null, fg_title: null })])
    expect(ep?.title).toBe('Unanalysed activity')
  })

  it('gives the same ids and rows when run twice over the same ticks', () => {
    const t = ticks(DAY, '10:00', 8)
    expect(run(t)).toEqual(run([...t].reverse()))
    expect(run(t)[0]?.id).toBe(`ep-${t[0]?.id}`)
  })

  it('uses each tick own offset for the logical day', () => {
    const utc = { tz_offset_min: 0 }
    const eps = run([
      tick('a', '2026-12-16T03:58:00.000Z', utc),
      tick('b', '2026-12-16T04:00:00.000Z', utc),
    ])
    expect(eps).toHaveLength(2)
  })
})
