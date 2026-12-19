import { describe, expect, it } from 'vitest'
import { canonicalUrl, documentRef, extractEntities, tickets } from '../src/entities.ts'
import { BUILT, capture, card, episode, ist, tick } from './seed.ts'

const DAY = '2026-12-16'

describe('canonicalUrl', () => {
  it('keeps host and path and drops scheme, www, query, fragment and trailing slash', () => {
    expect(canonicalUrl('HTTPS://www.GitHub.com/acme/app/pull/7/?tab=files#diff')).toBe(
      'github.com/acme/app/pull/7',
    )
    expect(canonicalUrl('example.com')).toBe('example.com')
    expect(canonicalUrl('http://localhost:3000/a?b=1')).toBe('localhost:3000/a')
  })

  it('rejects text that is not a web address', () => {
    expect(canonicalUrl('Roadmap')).toBeNull()
    expect(canonicalUrl('two words.com')).toBeNull()
    expect(canonicalUrl('file:///C:/a.txt')).toBeNull()
    expect(canonicalUrl('')).toBeNull()
  })
})

describe('documentRef', () => {
  it('splits a repo root from the relative path and drops worktree folders', () => {
    expect(documentRef('/home/me/code/smt/src/main.ts')).toEqual({
      repo: 'smt',
      name: 'smt/src/main.ts',
    })
    expect(documentRef('C:\\Users\\me\\source\\repos\\Shop\\docs\\a.md')).toEqual({
      repo: 'Shop',
      name: 'Shop/docs/a.md',
    })
    expect(
      documentRef('\\\\wsl.localhost\\Ubuntu\\home\\me\\code\\smt\\.worktrees\\memory\\src\\a.ts'),
    ).toEqual({
      repo: 'smt',
      name: 'smt/src/a.ts',
    })
  })

  it('uses a known repo root over the folder guess', () => {
    const roots = ['/home/me/code/personal/smt']
    expect(documentRef('/home/me/code/personal/smt/README.md', roots)).toEqual({
      repo: 'smt',
      name: 'smt/README.md',
    })
  })

  it('keeps a path outside any repo and a plain document title as they are', () => {
    expect(documentRef('/etc/hosts')).toEqual({ repo: null, name: '/etc/hosts' })
    expect(documentRef('/home/me/code/notes.txt')).toEqual({
      repo: null,
      name: '/home/me/code/notes.txt',
    })
    expect(documentRef('  Q3   plan.docx ')).toEqual({ repo: null, name: 'Q3 plan.docx' })
    expect(documentRef('  ')).toBeNull()
  })
})

describe('tickets', () => {
  it('finds ticket ids and skips common false matches', () => {
    expect(
      tickets('SMT-12 fixes UTF-8 and SHA-256, see ABC-7 and SMT-12', 'cve-2024-1 CVE-2024-9'),
    ).toEqual(['SMT-12', 'ABC-7'])
  })
})

describe('extractEntities', () => {
  const cards = [
    card('c1', ist(DAY, '10:00'), ist(DAY, '10:30'), { category: 'Meeting', title: 'Standup' }),
  ]
  const caps = [
    capture('f1', ist(DAY, '09:00'), {
      urls: [
        'https://github.com/acme/app/issues/3?x=1',
        'https://www.github.com/acme/app/issues/3/',
      ],
      documents: ['/home/me/code/smt/src/a.ts', 'https://docs.example.com/spec#top'],
      activity: 'fixing SMT-3',
      people: ['Asha  Rao', 'asha rao', ' '],
    }),
    capture('f2', ist(DAY, '10:05'), { people: ['Asha Rao'] }),
  ]
  const episodes = [episode('ep-1', ist(DAY, '09:00'), { end_ts: ist(DAY, '09:10') })]

  const out = extractEntities(caps, cards, episodes, [tick('t', ist(DAY, '09:00'))], [], BUILT)
  const byId = new Map(out.entities.map((e) => [e.id, e]))

  it('writes one entity per canonical url, document, repo, ticket, person and meeting', () => {
    expect([...byId.keys()].sort()).toEqual([
      'document:smt/src/a.ts',
      'meeting:standup|2026-12-16',
      'person:asha rao',
      'repo:smt',
      'ticket:SMT-3',
      'url:docs.example.com/spec',
      'url:github.com/acme/app/issues/3',
    ])
  })

  it('keeps the first spelling, first and last seen, and a case-folded alias key', () => {
    const asha = byId.get('person:asha rao')
    expect(asha?.name).toBe('Asha Rao')
    expect(asha?.first_seen).toBe(ist(DAY, '09:00'))
    expect(asha?.last_seen).toBe(ist(DAY, '10:05'))
    expect(out.aliases.find((a) => a.entity_id === 'person:asha rao')?.alias).toBe('asha rao')
  })

  it('links mentions to the episode that holds the capture and marks attendees', () => {
    const m = out.mentions.filter((x) => x.entity_id === 'url:github.com/acme/app/issues/3')
    expect(m).toHaveLength(1)
    expect(m[0]?.episode_id).toBe('ep-1')
    const roles = out.mentions
      .filter((x) => x.capture_id === 'f2')
      .map((x) => [x.entity_id, x.role])
    expect(roles).toContainEqual(['person:asha rao', 'attendee'])
    expect(roles).toContainEqual(['meeting:standup|2026-12-16', 'attended'])
    expect(out.mentions.find((x) => x.capture_id === 'f2')?.episode_id).toBeNull()
  })
})
