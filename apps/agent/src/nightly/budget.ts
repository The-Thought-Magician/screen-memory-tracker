export const MAX_INPUT_TOKENS = 40_000
export const RETRY_ROOM_TOKENS = 1_500
const CHARS_PER_TOKEN = 4

export const tokens = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN)

export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

// One JSON row per line; "<" is escaped so screen text cannot close the data block.
export function quoted(rows: readonly unknown[]): string {
  const lines = rows.map((row) => JSON.stringify(row).replaceAll('<', '\\u003c'))
  return `<data>\n${lines.join('\n')}\n</data>`
}

export type Fitted<T> = { kept: T[]; dropped: number; text: string }

// `rows` come most important first; the longest prefix whose rendered prompt fits is kept.
export function fit<T>(
  rows: readonly T[],
  render: (kept: T[], dropped: number) => string,
): Fitted<T> {
  const room = MAX_INPUT_TOKENS - RETRY_ROOM_TOKENS
  const at = (n: number) => render(rows.slice(0, n), rows.length - n)
  let lo = 0
  let hi = rows.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (tokens(at(mid)) <= room) lo = mid
    else hi = mid - 1
  }
  return { kept: rows.slice(0, lo), dropped: rows.length - lo, text: at(lo) }
}

export const droppedNote = (dropped: number, what: string): string =>
  dropped > 0 ? `${dropped} ${what} were left out to keep this input small.` : ''
