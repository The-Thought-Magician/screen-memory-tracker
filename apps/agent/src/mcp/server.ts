import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { get, neighbors, timeline } from './browse.ts'
import { type Ctx, stamp } from './context.ts'
import { entity } from './entity.ts'
import { facts } from './facts.ts'
import { coverage, metrics } from './metrics.ts'
import { search } from './search.ts'
import { sql } from './sql.ts'
import { boundsOf, resolveTime } from './timespec.ts'

export const SERVER_NAME = 'memory'
export const TOOLS = [
  'resolve_time',
  'search',
  'timeline',
  'neighbors',
  'entity',
  'facts',
  'metrics',
  'coverage',
  'get',
  'sql',
] as const

const time = (what: string) =>
  z
    .string()
    .describe(
      `${what}: a phrase like "yesterday" or "last Tuesday afternoon", YYYY-MM-DD, or an ISO time`,
    )

type Reply = { content: { type: 'text'; text: string }[]; isError?: true }

async function reply(job: () => Promise<unknown>): Promise<Reply> {
  try {
    return { content: [{ type: 'text', text: JSON.stringify(stamp(await job())) }] }
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error)
    return { content: [{ type: 'text', text: `error: ${text}` }], isError: true }
  }
}

export function createServer(ctx: Ctx): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: '1.0.0' })
  const range = (from: string, to: string) => {
    const r = boundsOf(from, to, ctx.now())
    return {
      from: r.from,
      to: Date.parse(r.to) > ctx.now().getTime() ? ctx.now().toISOString() : r.to,
    }
  }
  const tool = server.registerTool.bind(server)

  tool(
    'resolve_time',
    {
      description:
        'Turns a time phrase into UTC bounds on 04:00 to 04:00 IST logical days. Every other tool also accepts phrases, so call this only to check a range.',
      inputSchema: { spec: z.string() },
    },
    ({ spec }) => reply(async () => resolveTime(spec, ctx.now())),
  )

  tool(
    'search',
    {
      description:
        'Full-text and fuzzy search fused by rank. Episodes first, with matching captures inside the top episodes. Always pass a time range. Use "or" between alternative words. Do not use it for "what was I doing"; use timeline.',
      inputSchema: {
        q: z.string().min(1),
        from: time('Start'),
        to: time('End'),
        level: z.enum(['episode', 'capture', 'card']).default('episode'),
        limit: z.number().int().min(1).max(30).default(10),
      },
    },
    ({ q, from, to, level, limit }) =>
      reply(() => search(ctx, { q, ...range(from, to), level, limit })),
  )

  tool(
    'timeline',
    {
      description:
        'Episodes, cards or day digests in time order. Start range questions here ("what did I do Tuesday afternoon").',
      inputSchema: {
        from: time('Start'),
        to: time('End'),
        level: z.enum(['episode', 'card', 'day']).default('episode'),
      },
    },
    ({ from, to, level }) => reply(() => timeline(ctx, range(from, to), level)),
  )

  tool(
    'neighbors',
    {
      description:
        'The episodes (or cards) just before and after one, by start time. Answers "what did I do right after".',
      inputSchema: {
        id: z.string(),
        direction: z.enum(['before', 'after', 'both']).default('both'),
        n: z.number().int().min(1).max(10).default(3),
      },
    },
    ({ id, direction, n }) => reply(() => neighbors(ctx, id, direction, n)),
  )

  tool(
    'entity',
    {
      description:
        'Finds a person, document, repo, ticket, url or meeting by name or alias, with its mention timeline in the range and first and last seen. Answers "when did I last work on X".',
      inputSchema: { name: z.string().min(1), from: time('Start'), to: time('End') },
    },
    ({ name, from, to }) => reply(() => entity(ctx, name, range(from, to))),
  )

  tool(
    'facts',
    {
      description:
        'Promises (commitments with their latest event as of a time), action items, decisions, deadlines, preferences and accounts, with the verbatim quote. Leave kind empty for promises and facts.',
      inputSchema: {
        kind: z
          .enum(['promise', 'action_item', 'decision', 'deadline', 'preference', 'account'])
          .optional(),
        person: z.string().optional(),
        status: z.enum(['open', 'done', 'superseded', 'dropped', 'snoozed']).optional(),
        from: time('Start'),
        to: time('End'),
        as_of: z.string().optional().describe('State as of this time; default now'),
      },
    },
    ({ kind, person, status, from, to, as_of }) =>
      reply(async () => {
        const asOf = as_of === undefined ? ctx.now().toISOString() : range(as_of, as_of).to
        return facts(ctx, { kind, person, status, range: range(from, to), asOf })
      }),
  )

  tool(
    'metrics',
    {
      description:
        'Exact minutes from the tracking ticks (active, focus, idle, locked, paused) or from cards (category, project), grouped. Never add up minutes yourself; use this.',
      inputSchema: {
        from: time('Start'),
        to: time('End'),
        group_by: z.enum(['total', 'day', 'week', 'app', 'category', 'project']).default('total'),
      },
    },
    ({ from, to, group_by }) => reply(() => metrics(ctx, range(from, to), group_by)),
  )

  tool(
    'coverage',
    {
      description:
        'When tracking was up, paused, asleep or off, and the gaps between ticks. Check it before saying nothing happened.',
      inputSchema: { from: time('Start'), to: time('End') },
    },
    ({ from, to }) => reply(() => coverage(ctx, range(from, to))),
  )

  tool(
    'get',
    {
      description:
        'One capture, card or episode in full, including visible_text. Use for exact strings.',
      inputSchema: { id: z.string() },
    },
    ({ id }) => reply(() => get(ctx, id)),
  )

  if (!ctx.noSql) {
    tool(
      'sql',
      {
        description:
          'Read-only escape hatch: one SELECT or WITH statement, 3 s timeout, 200 rows. Use only when the other tools cannot express the question.',
        inputSchema: { query: z.string().min(1) },
      },
      ({ query }) => reply(() => sql(ctx, query)),
    )
  }

  return server
}
