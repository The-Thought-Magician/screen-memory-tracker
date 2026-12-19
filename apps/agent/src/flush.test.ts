import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Query } from '@smt/db'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flush } from './flush.ts'
import { openStore, type Store } from './store.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
const NOW = new Date('2026-12-19T10:00:00Z')
let dir = ''
let store: Store

function fake(failOn?: string): { q: Query; tables: string[] } {
  const tables: string[] = []
  const q: Query = async (text) => {
    const table = /INSERT INTO (\w+)/.exec(text)?.[1] ?? ''
    if (table === failOn) throw new Error('network down')
    tables.push(table)
    return []
  }
  return { q, tables }
}

beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'flush-'))
  store = openStore(join(dir, 'agent.db'), () => NOW)
})
afterEach(async () => {
  store.close()
  await rm(dir, { recursive: true, force: true })
})

const tick = (id: string) => ({ id, ts: NOW.toISOString(), frame_ids: [] })

describe('flush', () => {
  it('sends one statement per table in the fixed order and marks the rows sent', async () => {
    store.enqueue('call_ledger', { id: 'l1' })
    store.enqueue('cards', { id: 'c1' })
    store.enqueue('ticks', tick('t1'))
    store.enqueue('ticks', tick('t2'))
    store.enqueue('coverage', { id: 'v1' })
    store.enqueue('frames', { id: 'f1' })
    store.enqueue('batches', { id: 'b1', frame_ids: [] })
    store.enqueue('captures', { id: 'p1' })
    const { q, tables } = fake()
    const result = await flush(store, q, NOW)
    expect(tables).toEqual([
      'coverage',
      'ticks',
      'frames',
      'batches',
      'captures',
      'cards',
      'call_ledger',
    ])
    expect(result).toEqual({ sent: 8, dropped: 0, error: null })
    expect(store.takeUnsent(10)).toEqual([])
  })

  it('marks only the tables that were written when one fails', async () => {
    store.enqueue('coverage', { id: 'v1' })
    store.enqueue('ticks', tick('t1'))
    store.enqueue('cards', { id: 'c1' })
    const { q, tables } = fake('ticks')
    const result = await flush(store, q, NOW)
    expect(tables).toEqual(['coverage'])
    expect(result).toMatchObject({ sent: 1, error: 'network down' })
    expect(store.takeUnsent(10).map((r) => r.table_name)).toEqual(['ticks', 'cards'])
  })

  it('sends again the rows left over from a failed run', async () => {
    store.enqueue('ticks', tick('t1'))
    await flush(store, fake('ticks').q, NOW)
    const { q, tables } = fake()
    const result = await flush(store, q, NOW)
    expect(tables).toEqual(['ticks'])
    expect(result.error).toBeNull()
  })

  it('works through more rows than one chunk', async () => {
    for (let i = 0; i < 1200; i++) store.enqueue('ticks', tick(`t${i}`))
    const { q, tables } = fake()
    const result = await flush(store, q, NOW)
    expect(result.sent).toBe(1200)
    expect(tables).toHaveLength(3)
  })

  it('reports a thrown value that is not an Error', async () => {
    store.enqueue('ticks', tick('t1'))
    const q: Query = async () => {
      throw 'refused'
    }
    expect((await flush(store, q, NOW)).error).toBe('refused')
  })

  it('does nothing and sends nothing when the outbox is empty', async () => {
    const { q, tables } = fake()
    expect(await flush(store, q, NOW)).toEqual({ sent: 0, dropped: 0, error: null })
    expect(tables).toEqual([])
  })

  it('deletes sent rows older than 8 days and keeps newer and unsent ones', async () => {
    const at = (iso: string) => openStore(join(dir, 'agent.db'), () => new Date(iso))
    store.close()
    let old = at('2026-12-01T00:00:00Z')
    old.enqueue('ticks', tick('old-sent'))
    old.enqueue('cards', { id: 'old-unsent' })
    old.markSent(old.takeUnsent(1).map((r) => r.id))
    old.close()
    old = at('2026-12-15T00:00:00Z')
    old.enqueue('ticks', tick('recent-sent'))
    old.markSent(
      old
        .takeUnsent(10)
        .filter((r) => r.row_json.includes('recent'))
        .map((r) => r.id),
    )
    old.close()
    store = openStore(join(dir, 'agent.db'), () => NOW)
    const result = await flush(store, fake('cards').q, NOW)
    expect(result.dropped).toBe(1)
    expect(store.counts()).toEqual([
      { table_name: 'cards', unsent: 1, sent: 0 },
      { table_name: 'ticks', unsent: 0, sent: 1 },
    ])
  })
})
