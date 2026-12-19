import type { Card, Project, ProjectRule, Tick } from '@smt/db'
import { canonicalUrl, documentRef, tickets } from './entities.ts'
import type { Seen } from './read.ts'
import { GUESS_MIN_CARDS, MODEL, PROMPT_VERSION } from './rules.ts'

type Kind = ProjectRule['kind']

// Most specific first: a repo or ticket match beats a bare app match.
const PRECEDENCE: readonly Kind[] = ['repo', 'ticket', 'url_host', 'title', 'app']

type Evidence = {
  repos: string[]
  paths: string[]
  prefixes: string[]
  hosts: string[]
  titles: string[]
  apps: string[]
}

export type Assigned = { projectOf: Map<string, string | null>; created: Project[] }

function evidenceOf(
  card: Card,
  ticks: readonly Tick[],
  captures: readonly Seen[],
  roots: readonly string[],
): Evidence {
  const inside = <T extends { ts: string }>(rows: readonly T[]) =>
    rows.filter((r) => r.ts >= card.start_ts && r.ts < card.end_ts)
  const t = inside(ticks)
  const c = inside(captures)
  const docs = c.flatMap((x) => x.documents)
  const urls = [...c.flatMap((x) => x.urls), ...t.flatMap((x) => (x.fg_url ? [x.fg_url] : []))]
  const titles = [card.title, ...t.flatMap((x) => (x.fg_title ? [x.fg_title] : [])), ...docs]
  const refs = docs.flatMap((d) => documentRef(d, roots) ?? [])
  return {
    repos: refs.flatMap((r) => (r.repo ? [r.repo.toLowerCase()] : [])),
    paths: docs.map((d) => d.replace(/\\/g, '/').toLowerCase()),
    prefixes: tickets(...titles, ...urls).map((id) => id.slice(0, id.indexOf('-'))),
    hosts: urls.flatMap((u) => canonicalUrl(u)?.split('/')[0] ?? []),
    titles,
    apps: [
      ...card.apps,
      ...c.flatMap((x) => x.apps),
      ...t.flatMap((x) => (x.fg_app ? [x.fg_app] : [])),
    ],
  }
}

function regex(pattern: string): RegExp | null {
  try {
    return new RegExp(pattern, 'i')
  } catch {
    return null
  }
}

function matches(rule: ProjectRule, ev: Evidence): boolean {
  const pat = rule.pattern.trim()
  if (pat === '') return false
  if (rule.kind === 'repo') {
    const p = pat.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    return ev.repos.includes(p) || ev.paths.some((path) => path === p || path.startsWith(`${p}/`))
  }
  if (rule.kind === 'ticket') return ev.prefixes.includes(pat.replace(/-$/, '').toUpperCase())
  if (rule.kind === 'url_host') {
    const host = pat.toLowerCase().replace(/^www\./, '')
    return ev.hosts.some((h) => h === host || h.endsWith(`.${host}`))
  }
  const re = regex(pat)
  return re !== null && (rule.kind === 'app' ? ev.apps : ev.titles).some((s) => re.test(s))
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

export function assignProjects(input: {
  cards: readonly Card[]
  ticks: readonly Tick[]
  captures: readonly Seen[]
  rules: readonly ProjectRule[]
  projects: readonly Project[]
  guessCounts: ReadonlyMap<string, number>
  builtAt: string
}): Assigned {
  const rules = [...input.rules].sort(
    (a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
  )
  const roots = rules.filter((r) => r.kind === 'repo').map((r) => r.pattern)
  const created = new Map<string, Project>()
  const byName = new Map<string, string>()
  for (const p of input.projects) {
    for (const name of [p.name, ...p.aliases]) byName.set(name.trim().toLowerCase(), p.id)
  }

  const projectOf = new Map<string, string | null>()
  for (const card of input.cards) {
    const ev = evidenceOf(card, input.ticks, input.captures, roots)
    let hit: string | null = null
    for (const kind of PRECEDENCE) {
      hit = rules.find((r) => r.kind === kind && matches(r, ev))?.project_id ?? null
      if (hit) break
    }
    const guess = card.project_guess?.trim() ?? ''
    const key = guess.toLowerCase()
    if (!hit && guess !== '') {
      hit = byName.get(key) ?? null
      const id = `p-${slug(guess)}`
      if (!hit && slug(guess) !== '' && (input.guessCounts.get(key) ?? 0) >= GUESS_MIN_CARDS) {
        hit = id
        byName.set(key, id)
        created.set(id, {
          id,
          name: guess,
          aliases: [],
          repo_paths: [],
          ticket_prefixes: [],
          url_hosts: [],
          summary: null,
          source_ids: [],
          prompt_version: PROMPT_VERSION,
          model: MODEL,
          built_at: input.builtAt,
        })
      }
    }
    projectOf.set(card.id, hit)
  }
  return { projectOf, created: [...created.values()] }
}
