import { describe, expect, it } from 'vitest'
import { presetHref, presetOf } from '../src/range.ts'
import { activeTab, TABS } from '../src/tabs.ts'

describe('activeTab', () => {
  it('maps every tab path to its tab', () => {
    for (const tab of TABS) expect(activeTab(tab.href).name).toBe(tab.name)
  })

  it('matches nested paths and falls back to the timeline', () => {
    expect(activeTab('/metrics/x').name).toBe('metrics')
    expect(activeTab('/metrics/tests').name).toBe('metrics')
    expect(activeTab('/nowhere').name).toBe('timeline')
  })
})

describe('range presets', () => {
  const end = '2026-12-19'

  it('names the ranges the segmented control offers', () => {
    expect(presetOf('2026-12-19', end, end)).toBe('today')
    expect(presetOf('2026-12-13', end, end)).toBe('week')
    expect(presetOf('2026-11-20', end, end)).toBe('month')
  })

  it('calls anything else custom', () => {
    expect(presetOf('2026-12-01', end, end)).toBe('custom')
    expect(presetOf('2026-12-13', '2026-12-18', end)).toBe('custom')
  })

  it('builds links that round-trip', () => {
    for (const preset of ['today', 'week', 'month'] as const) {
      const params = new URL(presetHref(preset, end), 'http://x').searchParams
      expect(presetOf(params.get('from') ?? '', params.get('to') ?? '', end)).toBe(preset)
    }
  })
})
