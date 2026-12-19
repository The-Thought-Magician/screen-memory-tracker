import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isPaused, pauseFor, resume } from './pause.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
const NOW = new Date('2026-12-19T10:00:00Z')
let dir = ''

beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'pause-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('pause', () => {
  it('is not paused without the file', () => {
    expect(isPaused(dir, NOW)).toBe(false)
  })

  it('stays paused without an end until resumed', () => {
    expect(pauseFor(dir, NOW)).toBeNull()
    expect(isPaused(dir, new Date('2027-01-01T00:00:00Z'))).toBe(true)
    resume(dir)
    expect(existsSync(join(dir, 'paused'))).toBe(false)
    expect(isPaused(dir, NOW)).toBe(false)
  })

  it('ends at the expiry', () => {
    expect(pauseFor(dir, NOW, 30)).toBe('2026-12-19T10:30:00.000Z')
    expect(isPaused(dir, new Date('2026-12-19T10:29:59Z'))).toBe(true)
    expect(isPaused(dir, new Date('2026-12-19T10:30:00Z'))).toBe(false)
  })

  it('treats an unreadable expiry as a pause without an end', async () => {
    await writeFile(join(dir, 'paused'), 'soon')
    expect(isPaused(dir, NOW)).toBe(true)
  })

  it('resume without a file is fine', () => {
    expect(() => resume(dir)).not.toThrow()
  })
})
