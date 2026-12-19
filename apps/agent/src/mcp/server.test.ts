import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { memoryDb, type Seeded } from '../../test/pg.ts'
import { createServer, TOOLS } from './server.ts'

let db: Seeded
let client: Client

beforeAll(async () => {
  db = await memoryDb()
  const [near, far] = InMemoryTransport.createLinkedPair()
  await createServer(db).connect(far)
  client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(near)
})
afterAll(async () => {
  await client.close()
  await db.close()
})

async function call(name: string, args: Record<string, unknown>) {
  const out = await client.callTool({ name, arguments: args })
  const content = out.content as { type: string; text: string }[]
  return { error: out.isError === true, text: content[0]?.text ?? '' }
}

describe('memory server', () => {
  it('lists exactly the tools the answerer allows', async () => {
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOLS].sort())
  })

  it('resolves a phrase against the question time, not the wall clock', async () => {
    const out = await call('resolve_time', { spec: 'yesterday' })
    expect(JSON.parse(out.text)).toMatchObject({
      from: '2026-12-17T22:30:00.000Z',
      from_ist: 'Fri 2026-12-18 04:00 IST',
    })
  })

  it('accepts phrases as ranges and adds IST labels', async () => {
    const out = await call('timeline', { from: 'last Thursday', to: 'last Thursday' })
    const body = JSON.parse(out.text)
    expect(body.rows.map((r: { id: string }) => r.id)).toEqual(['e1', 'e2'])
    expect(body.rows[0].start_ts_ist).toBe('Thu 2026-12-17 10:30 IST')
  })

  it('searches, reads metrics and runs sql through the wire', async () => {
    const found = await call('search', { q: 'webhook', from: '2026-12-17', to: '2026-12-17' })
    expect(JSON.parse(found.text).results[0].id).toBe('e1')
    const minutes = await call('metrics', { from: '2026-12-17', to: '2026-12-17' })
    expect(JSON.parse(minutes.text).rows[0].active_min).toBe(34)
    const rows = await call('sql', { query: 'select count(*)::int as n from cards' })
    expect(JSON.parse(rows.text).rows).toEqual([{ n: 2 }])
  })

  it('reaches the rest of the tools', async () => {
    const day = { from: '2026-12-17', to: '2026-12-17' }
    expect(JSON.parse((await call('neighbors', { id: 'e1' })).text).after[0].id).toBe('e2')
    expect(JSON.parse((await call('get', { id: 'f1' })).text).found).toBe(true)
    expect(JSON.parse((await call('entity', { name: 'Priya', ...day })).text).matches).toHaveLength(
      1,
    )
    expect(JSON.parse((await call('coverage', day)).text).tick_gaps).toHaveLength(1)
    const promises = await call('facts', { kind: 'promise', ...day, as_of: '2026-12-17T12:00:00Z' })
    expect(JSON.parse(promises.text).commitments[0].status_as_of).toBe('open')
    const now = await call('facts', { kind: 'promise', ...day })
    expect(JSON.parse(now.text).as_of).toBe('2026-12-19T10:00:00.000Z')
  })

  it('returns a readable error for a bad range or query', async () => {
    const range = await call('timeline', { from: 'garbage', to: 'today' })
    expect(range.error).toBe(true)
    expect(range.text).toMatch(/^error: cannot read time spec/)
    const write = await call('sql', { query: 'delete from ticks' })
    expect(write.error).toBe(true)
    expect(write.text).toMatch(/only a single SELECT/)
  })
})

describe('memory server without sql', () => {
  it('does not offer the sql tool', async () => {
    const bare = await memoryDb()
    const [near, far] = InMemoryTransport.createLinkedPair()
    await createServer({ ...bare, noSql: true }).connect(far)
    const c = new Client({ name: 'test', version: '1.0.0' })
    await c.connect(near)
    expect((await c.listTools()).tools.map((t) => t.name)).not.toContain('sql')
    await c.close()
    await bare.close()
  })
})

describe('memory server as of an earlier time', () => {
  it('clamps every range to the asked time', async () => {
    const early = await memoryDb()
    const [near, far] = InMemoryTransport.createLinkedPair()
    await createServer({ ...early, now: () => new Date('2026-12-17T05:30:00Z') }).connect(far)
    const asked = new Client({ name: 'test', version: '1.0.0' })
    await asked.connect(near)
    const run = async (name: string, args: Record<string, unknown>) => {
      const out = await asked.callTool({ name, arguments: args })
      return JSON.parse((out.content as { text: string }[])[0]?.text ?? '')
    }
    const wide = { from: '2026-12-01', to: '2026-12-31' }
    expect((await run('timeline', wide)).rows.map((r: { id: string }) => r.id)).toEqual([
      'e0',
      'e1',
    ])
    expect((await run('metrics', wide)).rows[0].active_min).toBe(22)
    expect((await run('facts', { ...wide, kind: 'promise', as_of: '2027-01-01' })).as_of).toBe(
      '2026-12-17T05:30:00.000Z',
    )
    await asked.close()
    await early.close()
  })
})
