import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prune, saveShot } from './shots.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
let dir = ''

beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'shots-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('saveShot', () => {
  it('writes a WebP under the UTC day and returns the frame row', async () => {
    const jpeg = await sharp({
      create: { width: 64, height: 32, channels: 3, background: '#336699' },
    })
      .jpeg()
      .toBuffer()
    const frame = await saveShot(dir, {
      id: 'f1',
      tick_id: 't1',
      ts: new Date('2026-12-19T23:58:07Z'),
      monitor: 2,
      focused: true,
      jpeg,
    })
    expect(frame).toMatchObject({
      id: 'f1',
      tick_id: 't1',
      ts: '2026-12-19T23:58:07.000Z',
      monitor: 2,
      focused: true,
      width: 64,
      height: 32,
      path: 'shots/2026/12/19/235807-m2.webp',
    })
    const bytes = await readFile(join(dir, frame.path))
    expect(bytes.subarray(8, 12).toString()).toBe('WEBP')
    expect(frame.sha1).toBe(createHash('sha1').update(bytes).digest('hex'))
  })
})

describe('prune', () => {
  const days = ['2026/10/30', '2026/11/18', '2026/11/19', '2026/12/19']

  it('deletes day folders older than 30 days and empty parents', async () => {
    for (const day of [...days, '2025/12/31'])
      await mkdir(join(dir, 'shots', day), { recursive: true })
    const removed = await prune(dir, new Date('2026-12-19T12:00:00Z'))
    expect(removed).toBe(3)
    expect(existsSync(join(dir, 'shots/2026/10'))).toBe(false)
    expect(existsSync(join(dir, 'shots/2025'))).toBe(false)
    expect(existsSync(join(dir, 'shots/2026/11/18'))).toBe(false)
    expect(existsSync(join(dir, 'shots/2026/11/19'))).toBe(true)
    expect(existsSync(join(dir, 'shots/2026/12/19'))).toBe(true)
  })

  it('does nothing when there are no shots', async () => {
    expect(await prune(dir, new Date('2026-12-19T12:00:00Z'))).toBe(0)
  })

  it('honours the days argument', async () => {
    await mkdir(join(dir, 'shots/2026/12/18'), { recursive: true })
    expect(await prune(dir, new Date('2026-12-19T12:00:00Z'), 0)).toBe(1)
  })
})
