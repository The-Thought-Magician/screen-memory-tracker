import type { Query } from '@smt/db'

export type Credential = {
  id: string
  public_key: string
  counter: number
  transports: string[]
}

const COLUMNS = 'id, public_key, counter::float8 AS counter, transports'

function toCredential(r: Record<string, unknown>): Credential {
  return {
    id: String(r.id),
    public_key: String(r.public_key),
    counter: Number(r.counter),
    transports: (r.transports as string[] | null) ?? [],
  }
}

export async function listCredentials(q: Query): Promise<Credential[]> {
  const rows = await q(`SELECT ${COLUMNS} FROM owner_credentials ORDER BY created_at`)
  return rows.map(toCredential)
}

export async function findCredential(q: Query, id: string): Promise<Credential | null> {
  const rows = await q(`SELECT ${COLUMNS} FROM owner_credentials WHERE id = $1`, [id])
  return rows[0] ? toCredential(rows[0]) : null
}

export async function saveCredential(q: Query, c: Credential): Promise<void> {
  await q(
    'INSERT INTO owner_credentials (id, public_key, counter, transports) VALUES ($1, $2, $3, $4)',
    [c.id, c.public_key, c.counter, c.transports],
  )
}

export async function saveCounter(q: Query, id: string, counter: number): Promise<void> {
  await q('UPDATE owner_credentials SET counter = $2 WHERE id = $1', [id, counter])
}
