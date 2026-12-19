import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { Pool } from '@neondatabase/serverless'
import { neonQuery } from '@smt/db'
import { createServer } from './server.ts'

const SQL_TIMEOUT_MS = 3000
const url = process.env.READER_DATABASE_URL
if (!url) {
  console.error('READER_DATABASE_URL is not set')
  process.exit(1)
}

const pool = new Pool({ connectionString: url })
const asked = process.env.SMT_NOW

const server = createServer({
  q: neonQuery(url),
  sandbox: async (text, params) => {
    const client = await pool.connect()
    try {
      await client.query('BEGIN READ ONLY')
      await client.query(`SET LOCAL statement_timeout = ${SQL_TIMEOUT_MS}`)
      return (await client.query(text, params)).rows
    } finally {
      await client.query('ROLLBACK').catch(() => undefined)
      client.release()
    }
  },
  now: () => (asked ? new Date(asked) : new Date()),
  ...(process.env.SMT_NO_SQL === '1' ? { noSql: true as const } : {}),
})

process.stdin.on('close', () => process.exit(0))
await server.connect(new StdioServerTransport())
