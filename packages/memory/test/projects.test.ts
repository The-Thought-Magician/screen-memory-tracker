import type { Project, ProjectRule } from '@smt/db'
import { describe, expect, it } from 'vitest'
import { assignProjects } from '../src/projects.ts'
import { BUILT, capture, card, ist, tick, ticks } from './seed.ts'

const DAY = '2026-12-16'
const C = card('c1', ist(DAY, '10:00'), ist(DAY, '10:20'), {
  title: 'Fix SMT-9 login',
  project_guess: 'Atlas',
})

const rule = (
  id: string,
  kind: ProjectRule['kind'],
  pattern: string,
  project_id: string,
  at = '2026-01-01',
): ProjectRule => ({
  id,
  kind,
  pattern,
  project_id,
  created_at: `${at}T00:00:00.000Z`,
})

const evidence = {
  ticks: ticks(DAY, '10:00', 5, { fg_url: 'https://app.acme.io/board', fg_title: 'Board' }),
  captures: [capture('f1', ist(DAY, '10:02'), { documents: ['/home/me/code/smt/src/a.ts'] })],
}

const assign = (rules: ProjectRule[], over: Partial<Parameters<typeof assignProjects>[0]> = {}) =>
  assignProjects({
    cards: [C],
    ...evidence,
    rules,
    projects: [],
    guessCounts: new Map(),
    builtAt: BUILT,
    ...over,
  })

describe('assignProjects', () => {
  it('matches a repo rule on the document path', () => {
    expect(assign([rule('r', 'repo', 'smt', 'p-repo')]).projectOf.get('c1')).toBe('p-repo')
    expect(assign([rule('r', 'repo', '/home/me/code/smt', 'p-path')]).projectOf.get('c1')).toBe(
      'p-path',
    )
  })

  it('matches ticket prefixes, url hosts, app and title patterns', () => {
    expect(assign([rule('r', 'ticket', 'SMT-', 'p-t')]).projectOf.get('c1')).toBe('p-t')
    expect(assign([rule('r', 'url_host', 'acme.io', 'p-u')]).projectOf.get('c1')).toBe('p-u')
    expect(assign([rule('r', 'app', '^code', 'p-a')]).projectOf.get('c1')).toBe('p-a')
    expect(assign([rule('r', 'title', 'login', 'p-ti')]).projectOf.get('c1')).toBe('p-ti')
  })

  it('prefers repo over ticket over url host over title over app, whatever the creation order', () => {
    const all = [
      rule('1', 'app', 'code', 'p-app', '2026-01-01'),
      rule('2', 'title', 'login', 'p-title', '2026-01-02'),
      rule('3', 'url_host', 'acme.io', 'p-host', '2026-01-03'),
      rule('4', 'ticket', 'SMT', 'p-ticket', '2026-01-04'),
      rule('5', 'repo', 'smt', 'p-repo', '2026-01-05'),
    ]
    expect(assign(all).projectOf.get('c1')).toBe('p-repo')
    expect(assign(all.slice(0, 4)).projectOf.get('c1')).toBe('p-ticket')
    expect(assign(all.slice(0, 3)).projectOf.get('c1')).toBe('p-host')
    expect(assign(all.slice(0, 2)).projectOf.get('c1')).toBe('p-title')
    expect(assign(all.slice(0, 1)).projectOf.get('c1')).toBe('p-app')
  })

  it('lets the earliest rule of a kind win', () => {
    const rules = [
      rule('b', 'app', 'code', 'p-late', '2026-02-01'),
      rule('a', 'app', 'code', 'p-early', '2026-01-01'),
    ]
    expect(assign(rules).projectOf.get('c1')).toBe('p-early')
  })

  it('skips empty patterns and invalid regexes', () => {
    const rules = [rule('a', 'title', '(', 'p-bad'), rule('b', 'app', ' ', 'p-empty')]
    expect(assign(rules).projectOf.get('c1')).toBeNull()
  })

  it('falls back to the project guess only when it appears on 3 or more cards', () => {
    expect(assign([], { guessCounts: new Map([['atlas', 2]]) })).toMatchObject({ created: [] })
    const out = assign([], { guessCounts: new Map([['atlas', 3]]) })
    expect(out.projectOf.get('c1')).toBe('p-atlas')
    expect(out.created.map((p) => [p.id, p.name])).toEqual([['p-atlas', 'Atlas']])
  })

  it('reuses an existing project by name or alias without creating one', () => {
    const existing = { id: 'p-9', name: 'Other', aliases: ['atlas'] } as Project
    const out = assign([], { projects: [existing] })
    expect(out.projectOf.get('c1')).toBe('p-9')
    expect(out.created).toEqual([])
  })

  it('lets a rule beat the guess and leaves a card with no evidence unassigned', () => {
    const out = assign([rule('r', 'app', 'code', 'p-rule')], {
      guessCounts: new Map([['atlas', 9]]),
    })
    expect(out.projectOf.get('c1')).toBe('p-rule')
    const bare = card('c2', ist(DAY, '12:00'), ist(DAY, '12:10'), { project_guess: '!!' })
    const lone = assign([], {
      cards: [bare],
      ticks: [tick('x', ist(DAY, '12:00'))],
      guessCounts: new Map([['!!', 5]]),
    })
    expect(lone.projectOf.get('c2')).toBeNull()
  })
})
