import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Query } from '@smt/db'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { QUOTA_KEY } from './analyse.ts'
import { type Cli, runCli } from './cli.ts'
import { openStore } from './store.ts'
import { LAST } from './tick.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
const NOW = new Date('2026-12-19T10:00:00Z')
let dir = ''
let out: string[] = []
let err: string[] = []
let queries: string[] = []

function cli(env: NodeJS.ProcessEnv = {}, connect?: Query): Cli {
  const q: Query = async (text) => {
    queries.push(text)
    return []
  }
  return {
    env: { SMT_DATA_DIR: dir, ...env },
    now: () => NOW,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    connect: () => connect ?? q,
  }
}

beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'cli-'))
  out = []
  err = []
  queries = []
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('smt pause and resume', () => {
  it('pauses with no end, then resumes', async () => {
    expect(await runCli(['pause'], cli())).toBe(0)
    expect(out).toEqual(['paused until you run smt resume'])
    expect(existsSync(join(dir, 'paused'))).toBe(true)
    expect(await runCli(['resume'], cli())).toBe(0)
    expect(existsSync(join(dir, 'paused'))).toBe(false)
  })

  it('pauses for a number of minutes', async () => {
    expect(await runCli(['pause', '45'], cli())).toBe(0)
    expect(out).toEqual(['paused until 2026-12-19T10:45:00.000Z'])
    expect(await readFile(join(dir, 'paused'), 'utf8')).toBe('2026-12-19T10:45:00.000Z')
  })

  it.each(['0', '-5', 'abc', '1.5'])('refuses %s minutes', async (minutes) => {
    expect(await runCli(['pause', minutes], cli())).toBe(2)
    expect(existsSync(join(dir, 'paused'))).toBe(false)
  })
})

describe('smt status', () => {
  it('reports an empty agent', async () => {
    expect(await runCli(['status'], cli())).toBe(0)
    expect(out).toEqual([
      'last tick: none',
      'paused: no',
      'quota pause: none',
      'unsent rows: 0',
      'last batch: none',
      'today: 0 calls, 0 tokens in, 0 out',
    ])
  })

  it('reports ticks, the outbox, the last batch, the quota pause and today', async () => {
    const store = openStore(join(dir, 'agent.db'), () => NOW)
    store.set(LAST, '2026-12-19T09:58:00.000Z')
    store.set(QUOTA_KEY, '2026-12-19T10:30:00.000Z')
    store.enqueue('ticks', { id: 't1' })
    store.enqueue('ticks', { id: 't2' })
    store.markSent(store.takeUnsent(1).map((r) => r.id))
    store.enqueue('batches', { id: 'b-1', status: 'pending', attempts: 0 })
    store.enqueue('batches', { id: 'b-1', status: 'done', attempts: 1 })
    const call = (id: string, ts: string, input: number, output: number) => ({
      id,
      ts,
      input_tokens: input,
      output_tokens: output,
    })
    store.enqueue('call_ledger', call('l1', '2026-12-19T08:00:00.000Z', 100, 10))
    store.enqueue('call_ledger', call('l2', '2026-12-19T09:00:00.000Z', 200, 20))
    store.enqueue('call_ledger', call('l0', '2026-12-18T09:00:00.000Z', 999, 99))
    store.close()
    await runCli(['pause', '10'], cli())
    out = []
    expect(await runCli(['status'], cli())).toBe(0)
    expect(out).toEqual([
      'last tick: 2026-12-19T09:58:00.000Z',
      'paused: yes',
      'quota pause: until 2026-12-19T10:30:00.000Z',
      'unsent rows: 6',
      '  batches: 2 unsent, 0 sent',
      '  call_ledger: 3 unsent, 0 sent',
      '  ticks: 1 unsent, 1 sent',
      'last batch: b-1 done, attempts 1',
      'today: 2 calls, 300 tokens in, 30 out',
    ])
  })

  it('ignores a quota pause that has ended', async () => {
    const store = openStore(join(dir, 'agent.db'))
    store.set(QUOTA_KEY, '2026-12-19T09:00:00.000Z')
    store.close()
    await runCli(['status'], cli())
    expect(out).toContain('quota pause: none')
  })
})

describe('smt flush', () => {
  it('sends the queue to the database', async () => {
    const store = openStore(join(dir, 'agent.db'))
    store.enqueue('coverage', { id: 'v1' })
    store.close()
    expect(await runCli(['flush'], cli({ DATABASE_URL: 'postgres://x' }))).toBe(0)
    expect(out).toEqual(['sent 1 rows, dropped 0 old rows'])
    expect(queries).toHaveLength(1)
  })

  it('exits 1 and says why when the network fails', async () => {
    const store = openStore(join(dir, 'agent.db'))
    store.enqueue('coverage', { id: 'v1' })
    store.close()
    const down: Query = async () => {
      throw new Error('network down')
    }
    expect(await runCli(['flush'], cli({ DATABASE_URL: 'postgres://x' }, down))).toBe(1)
    expect(err).toEqual(['flush stopped: network down'])
  })

  it('needs DATABASE_URL', async () => {
    expect(await runCli(['flush'], cli())).toBe(1)
    expect(err).toEqual(['DATABASE_URL is not set'])
  })
})

describe('smt migrate', () => {
  it('applies the migrations through the connection', async () => {
    expect(await runCli(['migrate'], cli({ DATABASE_URL: 'postgres://x' }))).toBe(0)
    expect(out[0]).toMatch(/^applied 001_/)
    expect(queries.some((text) => text.includes('schema_migrations'))).toBe(true)
  })

  it('says when nothing is left to apply', async () => {
    const done: Query = async (text) =>
      text.startsWith('SELECT name') ? [{ name: '001_init.sql' }, { name: '002_reader.sql' }] : []
    await runCli(['migrate'], cli({ DATABASE_URL: 'postgres://x' }, done))
    expect(out).toEqual(['nothing to apply'])
  })

  it('needs DATABASE_URL', async () => {
    expect(await runCli(['migrate'], cli())).toBe(1)
    expect(err).toEqual(['DATABASE_URL is not set'])
  })

  it('reports a failed statement as one line', async () => {
    const broken: Query = async () => {
      throw new Error('connection refused')
    }
    expect(await runCli(['migrate'], cli({ DATABASE_URL: 'postgres://x' }, broken))).toBe(1)
    expect(err).toEqual(['smt migrate: connection refused'])
  })

  it('reports a thrown value that is not an Error', async () => {
    const broken: Query = async () => {
      throw 'refused'
    }
    await runCli(['migrate'], cli({ DATABASE_URL: 'postgres://x' }, broken))
    expect(err).toEqual(['smt migrate: refused'])
  })
})

describe('usage', () => {
  it('prints the commands for an unknown or missing one', async () => {
    expect(await runCli(['nope'], cli())).toBe(2)
    expect(await runCli([], cli())).toBe(2)
    expect(err).toHaveLength(2)
    expect(err[0]).toMatch(/^usage: smt/)
  })
})

describe('smt setup-code', () => {
  it('stores a hashed code and prints the plain one', async () => {
    expect(await runCli(['setup-code'], cli({ DATABASE_URL: 'postgres://x' }))).toBe(0)
    expect(out[0]).toMatch(/^setup code: \S{8} \(valid 15 minutes, one use\)$/)
    expect(queries.some((text) => text.includes('setup_codes'))).toBe(true)
  })

  it('needs DATABASE_URL', async () => {
    expect(await runCli(['setup-code'], cli())).toBe(1)
    expect(err).toEqual(['DATABASE_URL is not set'])
  })
})
