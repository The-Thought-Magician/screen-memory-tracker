import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/

function unquote(raw: string): string {
  const text = raw.trim()
  const quote = text[0]
  if ((quote === "'" || quote === '"') && text.length > 1 && text.endsWith(quote)) {
    return text.slice(1, -1)
  }
  return text
}

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const m = LINE.exec(line)
    if (m?.[1] !== undefined && m[2] !== undefined) out[m[1]] = unquote(m[2])
  }
  return out
}

// Fills variables that are not already set from a KEY='value' file; a missing file adds nothing.
export function withEnvFile(env: NodeJS.ProcessEnv, path: string): NodeJS.ProcessEnv {
  if (!existsSync(path)) return env
  return { ...parseEnv(readFileSync(path, 'utf8')), ...env }
}

export function dataDirOf(env: NodeJS.ProcessEnv): string {
  return env.SMT_DATA_DIR ?? join(homedir(), '.local/share/smt')
}
