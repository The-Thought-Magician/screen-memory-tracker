import type { Coverage } from '@smt/db'
import { describe, expect, it } from 'vitest'
import { buildDays, dayMetrics, weekRow } from '../src/metrics.ts'
import { BUILT, card, episode, ist, tick, ticks } from './seed.ts'

const DAY = '2026-12-16'
const NOW = new Date('2026-12-30T00:00:00.000Z')
const base = { day: DAY, fallbackOffset: 330, episodes: [], coverage: [], now: NOW }
const m = (over: Partial<Parameters<typeof dayMetrics>[0]>) => {
  const out = dayMetrics({ ...base, ticks: [], cards: [], ...over })
  if (!out) throw new Error('no metrics')
  return out
}

describe('dayMetrics', () => {
  it('never exceeds 1440 minutes even with overlapping cards, duplicate ticks and a card across the day edge', () => {
    const t = [...ticks(DAY, '04:00', 720), ...ticks(DAY, '04:00', 720, {}, 'dup')]
    const cards = [
      card('big', ist('2026-12-15', '00:00'), ist('2026-12-18', '00:00'), { category: 'Meeting' }),
      card('work', ist(DAY, '03:00'), ist(DAY, '23:00')),
    ]
    const out = m({ ticks: t, cards })
    expect(out.window_min).toBe(1440)
    for (const key of [
      'active_min',
      'focus_min',
      'meeting_min',
      'idle_min',
      'unknown_min',
      'longest_focus_min',
    ]) {
      expect(out[key] as number).toBeLessThanOrEqual(1440)
    }
    expect(out.meeting_min).toBe(1440)
    expect((out.active_min as number) + (out.unknown_min as number)).toBe(1440)
    expect(out.focus_min).toBe(0)
  })

  it('reports unknown time separately and never counts it as idle', () => {
    const t = [...ticks(DAY, '10:00', 5), ...ticks(DAY, '10:10', 5, { state: 'idle' }, 'i')]
    const coverage: Coverage[] = [
      { id: 'c1', from_ts: ist(DAY, '04:00'), to_ts: ist(DAY, '08:00'), kind: 'asleep' },
      { id: 'c2', from_ts: ist(DAY, '08:00'), to_ts: ist(DAY, '09:00'), kind: 'agent_down' },
      { id: 'c3', from_ts: ist(DAY, '20:00'), to_ts: null, kind: 'agent_up' },
    ]
    const out = m({ ticks: t, coverage })
    expect(out.active_min).toBe(10)
    expect(out.idle_min).toBe(10)
    expect(out.unknown_min).toBe(1420)
    expect(out.unknown_by).toEqual({
      agent_down: 60,
      asleep: 240,
      quota_paused: 0,
      untracked: 1120,
    })
    expect(
      (out.active_min as number) + (out.idle_min as number) + (out.unknown_min as number),
    ).toBe(1440)
  })

  it('stops the in-progress day at now and returns nothing for a future day', () => {
    const now = new Date(ist(DAY, '06:00'))
    expect(m({ now, ticks: ticks(DAY, '04:00', 3) }).window_min).toBe(120)
    expect(dayMetrics({ ...base, now, day: '2026-12-17', ticks: [], cards: [] })).toBeNull()
  })

  it('counts focus on the focused monitor ticks and meetings from the cards on either monitor', () => {
    const cards = [
      card('a', ist(DAY, '10:00'), ist(DAY, '10:20')),
      card('b', ist(DAY, '10:20'), ist(DAY, '10:40'), { category: 'Meeting', title: 'Standup' }),
      card('c', ist(DAY, '10:40'), ist(DAY, '10:50'), { category: 'Social', title: 'Feed' }),
    ]
    const out = m({ ticks: ticks(DAY, '10:00', 25), cards })
    expect(out.active_min).toBe(50)
    expect(out.focus_min).toBe(20)
    expect(out.meeting_min).toBe(20)
    expect(out.context_switches).toBe(2)
    expect(out.category_min).toEqual({ Coding: 20, Meeting: 20, Social: 10 })
  })

  it('merges focus cards across a gap under 5 minutes but not 5 or more', () => {
    const close = [
      card('a', ist(DAY, '10:00'), ist(DAY, '10:20')),
      card('b', ist(DAY, '10:24'), ist(DAY, '10:40'), { title: 'More' }),
    ]
    expect(m({ cards: close }).longest_focus_min).toBe(40)
    const far = [close[0], card('b', ist(DAY, '10:25'), ist(DAY, '10:40'), { title: 'More' })]
    expect(m({ cards: far as typeof close }).longest_focus_min).toBe(20)
  })

  it('ranks top apps, counts unanalysed time and sums minutes per project from episodes', () => {
    const t = [
      ...ticks(DAY, '10:00', 3),
      ...ticks(DAY, '10:06', 2, { fg_app: 'chrome.exe' }, 'c'),
      tick('n', ist(DAY, '10:12'), { fg_app: null }),
    ]
    const episodes = [
      episode('e1', ist(DAY, '10:00'), { active_min: 6, project_id: 'p1' }),
      episode('e2', ist(DAY, '10:06'), { active_min: 4 }),
      episode('e3', ist('2026-12-17', '10:06'), { active_min: 4, project_id: 'p1' }),
    ]
    const out = m({ ticks: t, episodes })
    expect(out.top_apps).toEqual([
      { app: 'Code', min: 6 },
      { app: 'chrome', min: 4 },
      { app: 'unknown', min: 2 },
    ])
    expect(out.unanalysed_min).toBe(12)
    expect(out.project_min).toEqual({ p1: 6, unassigned: 4 })
    expect(out.episodes).toBe(2)
  })

  it('uses the offset of the first tick of the day', () => {
    const t = [tick('a', '2026-12-16T05:00:00.000Z', { tz_offset_min: 0 })]
    expect(m({ ticks: t }).active_min).toBe(2)
  })
})

describe('buildDays and weekRow', () => {
  it('builds a day row with a null digest and skips future days', () => {
    const rows = buildDays(
      [DAY, '2027-01-05'],
      { ...base, ticks: ticks(DAY, '10:00', 2), cards: [] },
      BUILT,
    )
    expect(rows.map((r) => [r.id, r.digest])).toEqual([[DAY, null]])
  })

  it('sums days of an ISO week, keeps the longest focus block and starts on Monday', () => {
    const day = (id: string, active: number, focus: number) => ({
      id,
      metrics: {
        active_min: active,
        longest_focus_min: focus,
        top_apps: [{ app: 'Code', min: active }],
        project_min: { p1: active },
        unknown_by: { asleep: 10 },
      },
    })
    const week = weekRow([day('2026-12-14', 100, 30), day('2026-12-16', 50, 45)], BUILT)
    expect(week).toMatchObject({ id: '2026-W51', start_day: '2026-12-14', digest: null })
    expect(week?.metrics).toMatchObject({
      days: 2,
      active_min: 150,
      longest_focus_min: 45,
      project_min: { p1: 150 },
      unknown_by: { asleep: 20 },
      top_apps: [{ app: 'Code', min: 150 }],
    })
    expect(weekRow([], BUILT)).toBeNull()
  })

  it('names the ISO week across a year edge', () => {
    expect(weekRow([{ id: '2027-01-01', metrics: {} }], BUILT)?.id).toBe('2026-W53')
    expect(weekRow([{ id: '2027-01-04', metrics: {} }], BUILT)?.id).toBe('2027-W01')
  })
})
