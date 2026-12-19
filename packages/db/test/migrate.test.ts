import { mkdir, rm, writeFile } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createReader, migrate } from '../src/migrate.ts'
import type { Query } from '../src/query.ts'
import { memoryDb } from './pg.ts'

const TABLES = [
  'ticks',
  'coverage',
  'frames',
  'batches',
  'cards',
  'captures',
  'episodes',
  'days',
  'weeks',
  'projects',
  'project_rules',
  'entities',
  'entity_aliases',
  'mentions',
  'commitments',
  'commitment_events',
  'facts',
  'questions',
  'answers',
  'call_ledger',
  'project_proposals',
  'owner_credentials',
  'setup_codes',
  'eval_questions',
  'eval_runs',
  'eval_results',
]

let q: Query
let close: () => Promise<void>

beforeAll(async () => {
  ;({ q, close } = await memoryDb())
})
afterAll(() => close())

describe('migrate', () => {
  it('applies each file once and records it', async () => {
    expect(await migrate(q)).toEqual([
      '001_init.sql',
      '002_reader.sql',
      '003_nightly.sql',
      '004_eval.sql',
    ])
    expect(await migrate(q)).toEqual([])
    const rows = await q('SELECT name FROM schema_migrations ORDER BY name')
    expect(rows.map((r) => r.name)).toEqual([
      '001_init.sql',
      '002_reader.sql',
      '003_nightly.sql',
      '004_eval.sql',
    ])
  })

  it('creates every table', async () => {
    const rows = await q(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`)
    const names = rows.map((r) => r.tablename)
    for (const t of TABLES) expect(names).toContain(t)
  })

  it('creates the full-text and trigram indexes', async () => {
    const rows = await q(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'`)
    const defs = new Map(rows.map((r) => [String(r.indexname), String(r.indexdef)]))
    const gin = (name: string, col: string) => {
      expect(defs.get(name), name).toMatch(new RegExp(`USING gin \\(${col}`))
    }
    gin('captures_tsv_idx', 'tsv')
    gin('captures_tsv_simple_idx', 'tsv_simple')
    gin('cards_tsv_idx', 'tsv')
    gin('episodes_tsv_idx', 'tsv')
    gin('ticks_fg_title_trgm', 'fg_title gin_trgm_ops')
    gin('entities_name_trgm', 'name gin_trgm_ops')
    gin('entity_aliases_alias_trgm', 'alias gin_trgm_ops')
  })

  it('indexes every time column', async () => {
    const rows = await q(`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'`)
    const defs = rows.map((r) => String(r.indexdef))
    const timed: [string, string][] = [
      ['ticks', 'ts'],
      ['coverage', 'from_ts'],
      ['coverage', 'to_ts'],
      ['frames', 'ts'],
      ['batches', 'from_ts'],
      ['batches', 'to_ts'],
      ['cards', 'start_ts'],
      ['cards', 'end_ts'],
      ['captures', 'ts'],
      ['episodes', 'start_ts'],
      ['episodes', 'end_ts'],
      ['weeks', 'start_day'],
      ['entities', 'first_seen'],
      ['entities', 'last_seen'],
      ['mentions', 'ts'],
      ['commitments', 'created_ts'],
      ['commitments', 'due_ts'],
      ['commitment_events', 'ts'],
      ['facts', 'valid_from'],
      ['questions', 'asked_at'],
      ['answers', 'answered_at'],
      ['call_ledger', 'ts'],
      ['project_rules', 'created_at'],
      ['entity_aliases', 'valid_from'],
      ['owner_credentials', 'created_at'],
      ['setup_codes', 'expires_at'],
    ]
    for (const [table, col] of timed) {
      expect(
        defs.some((d) => d.includes(` ON public.${table} USING btree (${col})`)),
        `${table}.${col}`,
      ).toBe(true)
    }
  })

  it('fills the generated tsv columns', async () => {
    await q(
      `INSERT INTO captures (frame_id, batch_id, ts, activity, visible_text, retrieval_text, keywords, capture_quality, confidence)
       VALUES ('f1', 'b1', '2026-12-16T08:35:00Z', 'coding', 'Straße Übung', 'Editing the parser', ARRAY['refactor','lexer'], 'good', 0.9)`,
    )
    const hit = await q(
      `SELECT frame_id FROM captures WHERE tsv @@ plainto_tsquery('english', 'edit parser lexer')`,
    )
    expect(hit).toEqual([{ frame_id: 'f1' }])
    const simple = await q(
      `SELECT frame_id FROM captures WHERE tsv_simple @@ plainto_tsquery('simple', 'übung')`,
    )
    expect(simple).toEqual([{ frame_id: 'f1' }])
  })

  it('answers trigram searches', async () => {
    await q(
      `INSERT INTO ticks (id, ts, tz_offset_min, state, idle_sec, changed, fg_title)
       VALUES ('t1', '2026-12-16T08:35:00Z', 330, 'active', 0, true, 'Pull request review - GitHub')`,
    )
    const rows = await q(`SELECT id FROM ticks WHERE fg_title % 'pull requset review'`)
    expect(rows).toEqual([{ id: 't1' }])
  })

  it('rolls back a failing file and leaves it unrecorded', async () => {
    const dir = new URL('../.scratch/bad/', import.meta.url)
    await mkdir(dir, { recursive: true })
    await writeFile(new URL('001_bad.sql', dir), 'CREATE TABLE half_done (id int); SELECT 1/0;')
    const fresh = await memoryDb()
    try {
      await expect(migrate(fresh.q, dir)).rejects.toThrow()
      const tables = await fresh.q(`SELECT tablename FROM pg_tables WHERE tablename = 'half_done'`)
      expect(tables).toEqual([])
      const done = await fresh.q('SELECT name FROM schema_migrations')
      expect(done).toEqual([])
    } finally {
      await fresh.close()
      await rm(new URL('../.scratch/', import.meta.url), { recursive: true, force: true })
    }
  })
})

describe('reader role', () => {
  it('can select memory tables but not auth tables, and cannot write', async () => {
    await createReader(q, 'pw-from-test-param')
    await createReader(q, 'pw-second-call')
    await q(`INSERT INTO setup_codes (hash, expires_at) VALUES (repeat('a', 64), now())`)
    await q('SET ROLE smt_reader')
    try {
      expect(await q('SELECT count(*)::int AS n FROM captures')).toEqual([{ n: 1 }])
      expect(await q('SELECT count(*)::int AS n FROM project_proposals')).toEqual([{ n: 0 }])
      expect(await q('SELECT count(*)::int AS n FROM commitments_view')).toEqual([{ n: 0 }])
      await expect(q('SELECT * FROM setup_codes')).rejects.toThrow(/permission denied/)
      await expect(q('SELECT * FROM owner_credentials')).rejects.toThrow(/permission denied/)
      await expect(q('SELECT * FROM eval_questions')).rejects.toThrow(/permission denied/)
      await expect(q('SELECT * FROM eval_results')).rejects.toThrow(/permission denied/)
      await expect(q(`DELETE FROM ticks`)).rejects.toThrow(/permission denied/)
    } finally {
      await q('RESET ROLE')
    }
    const role = await q(`SELECT rolcanlogin FROM pg_roles WHERE rolname = 'smt_reader'`)
    expect(role).toEqual([{ rolcanlogin: true }])
  })
})
