import type { Query } from '@smt/db'
import { formatLocal } from '@smt/db/time'
import { IST_MIN } from './timespec.ts'

export type Ctx = { q: Query; sandbox: Query; now(): Date; noSql?: true }

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}(?::?\d{2})?)$/
const RAW = new Set(['built_at'])

function asIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string' && STAMP.test(value)) return new Date(value).toISOString()
  return null
}

// Turns every timestamp into UTC ISO text and adds a `<key>_ist` sibling with the local label.
export function stamp(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stamp)
  const iso = asIso(value)
  if (iso !== null) return iso
  if (typeof value !== 'object' || value === null) return value
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    const at = asIso(item)
    if (at === null) {
      out[key] = stamp(item)
      continue
    }
    out[key] = at
    if (!RAW.has(key)) out[`${key}_ist`] = formatLocal(at, IST_MIN)
  }
  return out
}
