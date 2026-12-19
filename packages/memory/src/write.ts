import { type Query, specs, type TableName } from '@smt/db'

const MAX_PARAMS = 60_000
const CAST = { v: '', arr: '::text[]', json: '::jsonb' } as const

export const KEEP_EXISTING = '(id) DO NOTHING'

// Inserts rows with a conflict clause of our own, for tables whose shared upsert would overwrite
// fields that other writers own (digests, statuses, first_seen).
export async function insertRows(
  q: Query,
  table: TableName,
  rows: readonly object[],
  conflict: string,
): Promise<number> {
  if (rows.length === 0) return 0
  const cols = Object.entries(specs[table].cols)
  const per = Math.floor(MAX_PARAMS / cols.length)
  for (let i = 0; i < rows.length; i += per) {
    const params: unknown[] = []
    const groups = (rows.slice(i, i + per) as Record<string, unknown>[]).map((row) => {
      const marks = cols.map(([name, kind]) => {
        const value = row[name] ?? null
        params.push(kind === 'json' ? JSON.stringify(value) : value)
        return `$${params.length}${CAST[kind]}`
      })
      return `(${marks.join(', ')})`
    })
    await q(
      `INSERT INTO ${table} (${cols.map(([name]) => name).join(', ')}) VALUES ${groups.join(', ')} ON CONFLICT ${conflict}`,
      params,
    )
  }
  return rows.length
}
