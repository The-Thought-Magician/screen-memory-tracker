import { readdir, readFile } from 'node:fs/promises'
import type { Query } from './query.ts'

const FILE_RE = /^\d{3}_[a-z0-9_]+\.sql$/

export const migrationsDir = new URL('../migrations/', import.meta.url)

export async function migrate(q: Query, dir: URL = migrationsDir): Promise<string[]> {
  await q(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
  )
  const done = new Set((await q('SELECT name FROM schema_migrations')).map((r) => r.name))
  const files = (await readdir(dir)).filter((f) => FILE_RE.test(f)).sort()
  const applied: string[] = []
  for (const name of files) {
    if (done.has(name)) continue
    const sql = await readFile(new URL(name, dir), 'utf8')
    await q(`${sql}\nINSERT INTO schema_migrations (name) VALUES ('${name}');`)
    applied.push(name)
  }
  return applied
}

export async function createReader(q: Query, password: string): Promise<void> {
  await q('SELECT smt_make_reader($1)', [password])
}
