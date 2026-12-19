import { PGlite } from '@electric-sql/pglite'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import type { Query } from '../src/query.ts'

export async function memoryDb(): Promise<{ q: Query; close: () => Promise<void> }> {
  const db = await PGlite.create({ extensions: { pg_trgm } })
  const q: Query = async (text, params) => {
    if (params === undefined) {
      const results = await db.exec(text)
      return (results.at(-1)?.rows ?? []) as Record<string, unknown>[]
    }
    return (await db.query(text, params)).rows as Record<string, unknown>[]
  }
  return { q, close: () => db.close() }
}
