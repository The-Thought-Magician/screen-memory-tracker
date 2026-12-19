import { Pool } from '@neondatabase/serverless'

export type Row = Record<string, unknown>

export type Query = (text: string, params?: unknown[]) => Promise<Row[]>

export function neonQuery(url: string): Query {
  const pool = new Pool({ connectionString: url })
  return async (text, params) => {
    const res = await pool.query(text, params)
    return res.rows
  }
}
