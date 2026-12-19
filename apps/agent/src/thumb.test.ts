import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { encodeThumb } from './thumb.ts'

const scratch = new URL('../../../.scratch/', import.meta.url).pathname
let dir = ''
let file = ''

beforeEach(async () => {
  await mkdir(scratch, { recursive: true })
  dir = await mkdtemp(join(scratch, 'thumb-'))
  file = join(dir, 'noise.webp')
  const raw = randomBytes(1600 * 1200 * 3)
  await writeFile(
    file,
    await sharp(raw, { raw: { width: 1600, height: 1200, channels: 3 } })
      .webp({ quality: 90 })
      .toBuffer(),
  )
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('encodeThumb', () => {
  it('returns a JPEG under the cap, even for a noisy frame', async () => {
    const jpeg = await encodeThumb(file, 400 * 1024)
    expect(jpeg.subarray(0, 2).toString('hex')).toBe('ffd8')
    expect(jpeg.length).toBeLessThanOrEqual(400 * 1024)
    expect((await sharp(jpeg).metadata()).format).toBe('jpeg')
  })

  it('steps quality and width down to fit a small cap', async () => {
    const jpeg = await encodeThumb(file, 30 * 1024)
    expect(jpeg.length).toBeLessThanOrEqual(30 * 1024)
    expect((await sharp(jpeg).metadata()).width).toBeLessThan(1280)
  })

  it('gives up when nothing fits', async () => {
    await expect(encodeThumb(file, 50)).rejects.toThrow(RangeError)
  })
})
