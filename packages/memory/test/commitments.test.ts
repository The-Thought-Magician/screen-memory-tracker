import { describe, expect, it } from 'vitest'
import { extractCommitments, parseDue } from '../src/commitments.ts'
import { BUILT, capture, ist, tick } from './seed.ts'

// 2026-12-16 is a Wednesday; due dates are the end of the named logical day (04:00 IST next day).
const WED = ist('2026-12-16', '15:00')
const due = (text: string | null, at = WED) => parseDue(text, at, 330)

describe('parseDue', () => {
  it('reads tomorrow, today and by EOD as the end of the logical day', () => {
    expect(due('tomorrow')).toBe(ist('2026-12-18', '04:00'))
    expect(due('by EOD')).toBe(ist('2026-12-17', '04:00'))
    expect(due('Today.')).toBe(ist('2026-12-17', '04:00'))
    expect(due('day after tomorrow')).toBe(ist('2026-12-19', '04:00'))
  })

  it('reads a bare weekday as its next occurrence, so Friday said on a Friday means next Friday', () => {
    expect(due('Friday')).toBe(ist('2026-12-19', '04:00'))
    expect(due('by friday', ist('2026-12-18', '11:00'))).toBe(ist('2026-12-26', '04:00'))
  })

  it('reads this weekday as the coming one, today included, and next weekday as next week', () => {
    expect(due('this Wednesday')).toBe(ist('2026-12-17', '04:00'))
    expect(due('this Thu')).toBe(ist('2026-12-18', '04:00'))
    expect(due('next Friday')).toBe(ist('2026-12-26', '04:00'))
    expect(due('next Monday')).toBe(ist('2026-12-22', '04:00'))
  })

  it('reads ISO dates and leaves everything else null', () => {
    expect(due('2026-12-25')).toBe(ist('2026-12-26', '04:00'))
    expect(due('2026-02-31')).toBeNull()
    expect(due('next week')).toBeNull()
    expect(due('next month')).toBeNull()
    expect(due('whenever')).toBeNull()
    expect(due(null)).toBeNull()
  })

  it('counts 01:30 IST as the previous logical day', () => {
    expect(due('tomorrow', ist('2026-12-17', '01:30'))).toBe(ist('2026-12-18', '04:00'))
  })
})

describe('extractCommitments', () => {
  const p = (text: string, over = {}) => ({
    text,
    direction: 'i_owe' as const,
    counterparty: 'Asha',
    due_text: 'Friday',
    quote: `I will ${text}`,
    ...over,
  })

  it('dedupes by normalised text, counterparty and day, keeping the earliest capture', () => {
    const caps = [
      capture('f2', ist('2026-12-16', '11:00'), { promises: [p('Send the doc!')] }),
      capture('f1', ist('2026-12-16', '10:00'), {
        promises: [p('send the  doc'), p('Call Bob', { counterparty: null })],
      }),
      capture('f3', ist('2026-12-17', '10:00'), { promises: [p('send the doc')] }),
      capture('f4', ist('2026-12-16', '12:00'), {
        promises: [p('send the doc', { counterparty: 'Ben' }), p('  ')],
      }),
    ]
    const out = extractCommitments(caps, [tick('t', ist('2026-12-16', '10:00'))], BUILT)
    expect(out.commitments.map((c) => [c.capture_id, c.text])).toEqual([
      ['f1', 'send the  doc'],
      ['f1', 'Call Bob'],
      ['f4', 'send the doc'],
      ['f3', 'send the doc'],
    ])
    expect(out.commitments).toHaveLength(4)
    expect(new Set(out.commitments.map((c) => c.id)).size).toBe(4)
    const first = out.commitments.find((c) => c.capture_id === 'f1' && c.counterparty === 'Asha')
    expect(first?.due_ts).toBe(ist('2026-12-19', '04:00'))
    expect(first?.status).toBe('open')
    expect(out.events).toHaveLength(4)
    expect(out.events[0]).toMatchObject({ kind: 'opened', by: 'rule', evidence_capture_id: 'f1' })
  })

  it('leaves due_ts null when the due text cannot be parsed', () => {
    const caps = [
      capture('f1', WED, {
        promises: [p('ship', { due_text: 'soon' }), p('plan', { due_text: null })],
      }),
    ]
    const out = extractCommitments(caps, [], BUILT)
    expect(out.commitments.map((c) => c.due_ts)).toEqual([null, null])
  })
})
