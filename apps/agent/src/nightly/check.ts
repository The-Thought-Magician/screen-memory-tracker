import { unverifiedNumbers } from '../cite.ts'

export const norm = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase()

export const unknownIds = (cited: readonly string[], known: ReadonlySet<string>): string[] =>
  cited.filter((id) => !known.has(id))

// Numbers in `text` that appear in none of `sources`; cited ids are removed first
// because they contain digits.
export function wrongNumbers(
  text: string,
  cited: readonly string[],
  sources: readonly string[],
): string[] {
  let bare = text
  for (const id of cited) bare = bare.replaceAll(id, ' ')
  return unverifiedNumbers(bare, [...sources])
}

export function quoteIn(quote: string, texts: readonly string[]): boolean {
  const wanted = norm(quote)
  return wanted.length > 0 && texts.some((t) => norm(t).includes(wanted))
}
