import type { Card, Entity, EntityAlias, EntityType, Episode, Mention, Tick } from '@smt/db'
import { logicalDay } from '@smt/db'
import type { Seen } from './read.ts'
import { MODEL, PROMPT_VERSION, SOURCE_CAP } from './rules.ts'
import { offsetAt } from './when.ts'

const TICKET_RE = /\b[A-Z]{2,}-\d+\b/g
const NOT_TICKETS = new Set(['UTF', 'SHA', 'ISO', 'AES', 'RSA', 'RFC', 'CVE', 'TLS', 'HTTP'])
const REPO_PARENTS = new Set([
  'repos',
  'repo',
  'code',
  'projects',
  'project',
  'work',
  'dev',
  'workspace',
  'workspaces',
  'git',
  'github',
  'gitlab',
  'source',
])
const REPO_INNER = new Set([
  'src',
  'lib',
  'app',
  'apps',
  'packages',
  'docs',
  'test',
  'tests',
  'internal',
  'cmd',
  'pkg',
  'scripts',
  'public',
  'node_modules',
  '.github',
  '.git',
])

export function tickets(...texts: readonly string[]): string[] {
  const found = new Set<string>()
  for (const text of texts) {
    for (const id of text.match(TICKET_RE) ?? []) {
      if (!NOT_TICKETS.has(id.slice(0, id.indexOf('-')))) found.add(id)
    }
  }
  return [...found]
}

export function canonicalUrl(raw: string): string | null {
  const s = raw.trim()
  if (s === '' || /\s/.test(s)) return null
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`
  if (!URL.canParse(full)) return null
  const url = new URL(full)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = url.host.toLowerCase().replace(/^www\./, '')
  if (!host.includes('.') && !host.startsWith('localhost')) return null
  return `${host}${url.pathname.replace(/\/+$/, '')}`
}

export type DocRef = { repo: string | null; name: string }

export function normalisePath(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\/\/wsl(?:\.localhost|\$)\/[^/]+/i, '')
    .replace(/^[a-z]:(?=\/)/i, '')
    .replace(/\/{2,}/g, '/')
}

function repoSplit(
  segments: string[],
  roots: readonly string[],
): { repo: string; rel: string[] } | null {
  const lower = `/${segments.join('/')}`.toLowerCase()
  for (const root of roots) {
    const r = normalisePath(root).replace(/\/+$/, '').toLowerCase()
    if (r !== '' && (lower === r || lower.startsWith(`${r}/`))) {
      const depth = r.split('/').filter(Boolean).length
      const repo = segments[depth - 1]
      return repo ? { repo, rel: segments.slice(depth) } : null
    }
  }
  const parent = segments.findIndex((s) => REPO_PARENTS.has(s.toLowerCase()))
  const rest = segments.slice(parent + 1)
  if (parent < 0 || rest.length < 2) return null
  const inner = rest.findIndex((s, i) => i > 0 && REPO_INNER.has(s.toLowerCase()))
  const at = inner > 0 ? inner - 1 : 0
  const repo = rest[at]
  return repo ? { repo, rel: rest.slice(at + 1) } : null
}

export function documentRef(raw: string, roots: readonly string[] = []): DocRef | null {
  const text = raw.trim().replace(/\s+/g, ' ')
  if (text === '') return null
  const path = normalisePath(text)
  if (!path.includes('/')) return { repo: null, name: text }
  const cleaned = path.split('/').filter(Boolean)
  const wt = cleaned.indexOf('.worktrees')
  const segments = wt >= 0 ? cleaned.filter((_, i) => i !== wt && i !== wt + 1) : cleaned
  const split = repoSplit(segments, roots)
  if (!split) return { repo: null, name: `/${segments.join('/')}` }
  return { repo: split.repo, name: [split.repo, ...split.rel].join('/') }
}

export type Extracted = { entities: Entity[]; aliases: EntityAlias[]; mentions: Mention[] }

type Draft = {
  type: EntityType
  name: string
  key: string
  first: string
  last: string
  ids: Set<string>
}

const fold = (s: string) => s.normalize('NFKC').toLowerCase()

export function extractEntities(
  captures: readonly Seen[],
  cards: readonly Card[],
  episodes: readonly Episode[],
  ticks: readonly Tick[],
  roots: readonly string[],
  builtAt: string,
): Extracted {
  const drafts = new Map<string, Draft>()
  const mentions = new Map<string, Mention>()
  const meetings = cards.filter((c) => c.category === 'Meeting')

  const touch = (type: EntityType, name: string, key: string, first: string, last: string) => {
    const id = `${type}:${key}`
    const d = drafts.get(id)
    if (!d) drafts.set(id, { type, name, key, first, last, ids: new Set() })
    else {
      if (first < d.first) d.first = first
      if (last > d.last) d.last = last
    }
    return id
  }
  const mention = (id: string, c: Seen, role: string) => {
    const d = drafts.get(id)
    if (d && d.ids.size < SOURCE_CAP) d.ids.add(c.frame_id)
    const episode = episodes.find((e) => e.start_ts <= c.ts && c.ts < e.end_ts)
    mentions.set(`mn:${c.frame_id}:${id}:${role}`, {
      id: `mn:${c.frame_id}:${id}:${role}`,
      entity_id: id,
      capture_id: c.frame_id,
      episode_id: episode?.id ?? null,
      role,
      ts: c.ts,
      source_ids: [c.frame_id],
      prompt_version: PROMPT_VERSION,
      model: MODEL,
      built_at: builtAt,
    })
  }

  for (const c of [...captures].sort((a, b) => a.ts.localeCompare(b.ts))) {
    const meeting = meetings.find((m) => m.start_ts <= c.ts && c.ts < m.end_ts)
    const see = (type: EntityType, name: string, key: string, role: string) =>
      mention(touch(type, name, key, c.ts, c.ts), c, role)

    const urls = [...c.urls, ...c.documents.filter((d) => /^https?:\/\//i.test(d))]
    for (const url of urls) {
      const canon = canonicalUrl(url)
      if (canon) see('url', canon, canon, 'visited')
    }
    for (const doc of c.documents.filter((d) => !/^https?:\/\//i.test(d))) {
      const ref = documentRef(doc, roots)
      if (!ref) continue
      if (ref.repo) see('repo', ref.repo, fold(ref.repo), 'worked_in')
      see('document', ref.name, fold(ref.name), 'open')
    }
    for (const id of tickets(...c.documents, ...c.urls, c.activity, ...c.action_items)) {
      see('ticket', id, id, 'referenced')
    }
    for (const person of c.people) {
      const name = person.trim().replace(/\s+/g, ' ')
      if (name !== '') see('person', name, fold(name), meeting ? 'attendee' : 'mentioned')
    }
    if (meeting) {
      const day = logicalDay(meeting.start_ts, offsetAt(ticks, meeting.start_ts))
      const title = meeting.title.trim()
      const id = touch('meeting', title, `${fold(title)}|${day}`, meeting.start_ts, meeting.end_ts)
      mention(id, c, 'attended')
    }
  }

  const entities: Entity[] = []
  const aliases: EntityAlias[] = []
  for (const [id, d] of drafts) {
    entities.push({
      id,
      type: d.type,
      name: d.name,
      first_seen: d.first,
      last_seen: d.last,
      source_ids: [...d.ids],
      prompt_version: PROMPT_VERSION,
      model: MODEL,
      built_at: builtAt,
    })
    aliases.push({
      id: `al:${id}`,
      entity_id: id,
      alias: d.key,
      source: 'code',
      valid_from: d.first,
    })
  }
  return { entities, aliases, mentions: [...mentions.values()] }
}
