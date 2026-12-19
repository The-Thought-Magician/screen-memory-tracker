import type { Ctx } from './context.ts'

export const SQL_ROWS = 200

function bare(query: string): string {
  return query
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"]|"")*"/g, '""')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
}

export function checkSelect(query: string): string {
  const text = bare(query).trim().replace(/;+$/, '').trim()
  if (!/^(select|with)\b/i.test(text))
    throw new RangeError('only a single SELECT or WITH query is allowed')
  if (text.includes(';')) throw new RangeError('only one statement is allowed')
  return query.trim().replace(/;+\s*$/, '')
}

export async function sql(ctx: Ctx, query: string) {
  const inner = checkSelect(query)
  const rows = await ctx.sandbox(`SELECT * FROM (${inner}\n) AS smt_rows LIMIT ${SQL_ROWS}`, [])
  return { rows, truncated: rows.length === SQL_ROWS }
}
