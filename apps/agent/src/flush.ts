import { type Query, type TableName, upsertRows } from '@smt/db'
import type { OutboxRow, Store } from './store.ts'

const ORDER: readonly TableName[] = [
  'coverage',
  'ticks',
  'frames',
  'batches',
  'captures',
  'cards',
  'call_ledger',
]
const CHUNK = 500
const KEEP_MS = 8 * 86_400_000

export type Flushed = { sent: number; dropped: number; error: string | null }

async function sendChunk(
  q: Query,
  store: Store,
  rows: OutboxRow[],
  result: Flushed,
): Promise<void> {
  for (const table of ORDER) {
    const own = rows.filter((r) => r.table_name === table)
    if (own.length === 0) continue
    await upsertRows(
      q,
      table,
      own.map((r) => JSON.parse(r.row_json) as object),
    )
    store.markSent(own.map((r) => r.id))
    result.sent += own.length
  }
}

// Sends unsent outbox rows in table order, a chunk at a time; stops at the first failure
// and leaves the rest for the next run.
export async function flush(store: Store, q: Query, now: Date = new Date()): Promise<Flushed> {
  const result: Flushed = { sent: 0, dropped: 0, error: null }
  try {
    for (;;) {
      const before = result.sent
      await sendChunk(q, store, store.takeUnsent(CHUNK), result)
      if (result.sent === before) break
    }
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e)
  }
  result.dropped = store.dropSent(new Date(now.getTime() - KEEP_MS).toISOString())
  return result
}
