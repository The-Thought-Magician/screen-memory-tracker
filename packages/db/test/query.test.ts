import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: { text: string; params: unknown[] | undefined; url: string | undefined }[] = []

vi.mock('@neondatabase/serverless', () => ({
  Pool: class {
    url: string | undefined
    constructor(opts: { connectionString?: string }) {
      this.url = opts.connectionString
    }
    async query(text: string, params?: unknown[]) {
      calls.push({ text, params, url: this.url })
      return { rows: [{ n: 1 }] }
    }
  },
}))

const { neonQuery } = await import('../src/query.ts')

beforeEach(() => {
  calls.length = 0
})

describe('neonQuery', () => {
  it('runs text and params on a pool for the given url and returns rows', async () => {
    const q = neonQuery('postgres://example.invalid/db')
    expect(await q('SELECT $1::int AS n', [1])).toEqual([{ n: 1 }])
    expect(calls).toEqual([
      { text: 'SELECT $1::int AS n', params: [1], url: 'postgres://example.invalid/db' },
    ])
  })
})
