import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { changedShare, createChange } from './change.ts'

const jpeg = (width: number, height: number, background: string, band = 0) =>
  sharp({ create: { width, height, channels: 3, background } })
    .composite(
      band > 0
        ? [
            {
              input: {
                create: { width, height: band, channels: 3, background: '#000000' },
              },
              top: 0,
              left: 0,
            },
          ]
        : [],
    )
    .jpeg()
    .toBuffer()

describe('change detection', () => {
  it('counts the first frame as changed', async () => {
    const change = createChange()
    expect(await change.changed(1, await jpeg(800, 450, '#ffffff'))).toBe(true)
  })

  it('treats an identical frame as unchanged', async () => {
    const change = createChange()
    const frame = await jpeg(800, 450, '#ffffff')
    await change.changed(1, frame)
    expect(await change.changed(1, frame)).toBe(false)
  })

  it('ignores a change under 1% of the screen', async () => {
    const change = createChange()
    await change.changed(1, await jpeg(800, 450, '#ffffff'))
    expect(await change.changed(1, await jpeg(800, 450, '#ffffff', 1))).toBe(false)
  })

  it('reports an edited line of text, about 2% of the screen', async () => {
    const change = createChange()
    await change.changed(1, await jpeg(800, 450, '#ffffff'))
    expect(await change.changed(1, await jpeg(800, 450, '#ffffff', 10))).toBe(true)
  })

  it('compares against the last changed frame, so slow drift adds up', async () => {
    const change = createChange()
    await change.changed(1, await jpeg(800, 450, '#ffffff'))
    expect(await change.changed(1, await jpeg(800, 450, '#ffffff', 2))).toBe(false)
    expect(await change.changed(1, await jpeg(800, 450, '#ffffff', 3))).toBe(true)
  })

  it('keeps one thumbnail per monitor', async () => {
    const change = createChange()
    const frame = await jpeg(800, 450, '#ffffff')
    await change.changed(1, frame)
    expect(await change.changed(2, frame)).toBe(true)
  })

  it('counts a new screen size as changed', async () => {
    const change = createChange()
    await change.changed(1, await jpeg(800, 450, '#ffffff'))
    expect(await change.changed(1, await jpeg(800, 600, '#ffffff'))).toBe(true)
  })

  it('counts only pixels that moved more than 24 grey levels', () => {
    expect(changedShare(Buffer.from([0, 0, 0, 0]), Buffer.from([255, 20, 25, 0]))).toBe(0.5)
  })
})
