import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { type Query, upsertRows } from '@smt/db'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { memoryDb, NOW, type Seeded } from '../../test/pg.ts'
import { streamOutput } from '../../test/stream.ts'
import type { Spawn } from '../claude.ts'
import { type Cli, runCli } from '../cli.ts'

const scratch = new URL('../../../../.scratch/', import.meta.url).pathname
let db: Seeded
let dir = ''
let out: string[] = []
let err: string[] = []
let argv: string[][] = []

beforeAll(async () => {
  db = await memoryDb()
  await upsertRows(db.q, 'eval_questions', [
    {
      id: 'q1',
      text: 'How many stripe webhook errors did I see?',
      type: 'count',
      asked_at: '2026-12-18T00:00:00Z',
      source: 'sql',
      status: 'accepted',
      created_at: '2026-12-18T00:00:00Z',
      gold_kind: 'number',
      gold: { value: 3 },
    },
  ])
})
afterAll(() => db.close())
beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'evalcmd-'))
  out = []
  err = []
  argv = []
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const spawn: Spawn = async (_file, args) => {
  argv.push(args)
  const cited = [{ id: 'f1', kind: 'capture' }]
  const output = args.includes('--mcp-config')
    ? {
        text: 'There were 3 of them.',
        cited,
        plan: { type: 'topic', time_spec: 'past 90 days' },
        coverage_note: '',
      }
    : { text: 'There were 3 of them.', cited }
  return { stdout: streamOutput({ output }), stderr: '', code: 0, timedOut: false }
}

function cli(env: NodeJS.ProcessEnv = {}, connect: Query = db.q): Cli {
  return {
    env: { SMT_DATA_DIR: dir, ...env },
    now: () => NOW,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    connect: () => connect,
    spawn,
  }
}

const URLS = { DATABASE_URL: 'x', READER_DATABASE_URL: 'y' }

describe('smt eval', () => {
  it('needs the owner database, and the reader for draft and run', async () => {
    expect(await runCli(['eval', 'run'], cli())).toBe(1)
    expect(err).toEqual(['DATABASE_URL is not set'])
    expect(await runCli(['eval', 'run'], cli({ DATABASE_URL: 'x' }))).toBe(1)
    expect(err.at(-1)).toBe('READER_DATABASE_URL is not set')
  })

  it('refuses an unknown subcommand and bad numbers', async () => {
    expect(await runCli(['eval', 'nope'], cli(URLS))).toBe(2)
    expect(await runCli(['eval', 'run', '--variant', 'x'], cli(URLS))).toBe(2)
    expect(await runCli(['eval', 'run', '--limit', '0'], cli(URLS))).toBe(2)
    expect(await runCli(['eval', 'generate', '--max', 'a'], cli(URLS))).toBe(2)
    expect(err.every((line) => line.startsWith('usage: smt eval'))).toBe(true)
  })

  it('generates questions from the ticks it can see', async () => {
    expect(await runCli(['eval', 'generate', '--max', '20', '--days', '5'], cli(URLS))).toBe(0)
    expect(out[0]).toMatch(/^made \d+ questions: \{/)
    await db.q("DELETE FROM eval_questions WHERE source = 'sql' AND id <> 'q1'")
  })

  it('runs one variant, writes a graded result and reports it', async () => {
    const code = await runCli(['eval', 'run', '--variant', 'b0', '--limit', '5'], cli(URLS))
    expect(code).toBe(0)
    expect(out[0]).toMatch(/^run \S+: answered 1, failed 0, 0 left$/)
    expect(argv).toHaveLength(1)
    expect(argv[0]).not.toContain('--mcp-config')
    const rows = await db.q('SELECT variant, correct, grader FROM eval_results')
    expect(rows).toEqual([{ variant: 'b0', correct: true, grader: 'code' }])
    out = []
    expect(await runCli(['eval', 'report'], cli(URLS))).toBe(1)
    expect(out.join('\n')).toContain('b0: 1/1 correct')
    expect(out.join('\n')).toContain('win rule: FAIL')
  })

  it('runs the full variant through the memory server with sql left out', async () => {
    await db.q('DELETE FROM eval_results')
    await runCli(['eval', 'run', '--variant', 'full'], cli({ ...URLS, SMT_EVAL_CAP: '5' }))
    const args = argv[0] ?? []
    expect(args).toContain('--mcp-config')
    expect(args[args.indexOf('--allowedTools') + 1]).not.toContain('sql')
    expect(await db.q('SELECT variant FROM eval_results')).toEqual([{ variant: 'full' }])
  })

  it('drafts content questions from the last week of cards', async () => {
    const reply: Spawn = async () => ({
      stdout: streamOutput({ output: { questions: [] } }),
      stderr: '',
      code: 0,
      timedOut: false,
    })
    const c = { ...cli(URLS), spawn: reply, now: () => new Date('2026-12-18T10:00:00Z') }
    expect(await runCli(['eval', 'draft'], c)).toBe(0)
    expect(out[0]).toBe('drafted 0 questions')
  })
})
