import { createHash, randomInt } from 'node:crypto'
import type { Query } from './query.ts'

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 8
const VALID_MINUTES = 15

export function hashSetupCode(code: string): string {
  return createHash('sha256').update(code.trim().toUpperCase()).digest('hex')
}

export async function createSetupCode(q: Query): Promise<string> {
  let code = ''
  for (let i = 0; i < CODE_LENGTH; i++) code += ALPHABET[randomInt(ALPHABET.length)]
  await q(
    `INSERT INTO setup_codes (hash, expires_at) VALUES ($1, now() + make_interval(mins => $2::int))`,
    [hashSetupCode(code), VALID_MINUTES],
  )
  return code
}

export async function consumeSetupCode(q: Query, code: string): Promise<boolean> {
  const rows = await q(
    `UPDATE setup_codes SET used_at = now()
     WHERE hash = $1 AND used_at IS NULL AND expires_at > now()
     RETURNING hash`,
    [hashSetupCode(code)],
  )
  return rows.length === 1
}

export async function checkSetupCode(q: Query, code: string): Promise<boolean> {
  const rows = await q(
    'SELECT 1 FROM setup_codes WHERE hash = $1 AND used_at IS NULL AND expires_at > now()',
    [hashSetupCode(code)],
  )
  return rows.length === 1
}
