import sharp from 'sharp'

const WIDTH = 320
const THRESHOLD = 0.01
const LEVEL = 24

type Thumb = { width: number; height: number; pixels: Buffer }

export type Change = {
  // True when the monitor's frame differs enough from the last frame that counted as changed.
  changed(monitor: number, jpeg: Buffer): Promise<boolean>
}

async function thumb(image: Buffer): Promise<Thumb> {
  const { data, info } = await sharp(image)
    .resize({ width: WIDTH })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return { width: info.width, height: info.height, pixels: data }
}

// Share of pixels that moved more than LEVEL grey levels; a mean over the whole screen hides an edited line.
export function changedShare(a: Buffer, b: Buffer): number {
  let n = 0
  for (let i = 0; i < a.length; i++) if (Math.abs((a[i] ?? 0) - (b[i] ?? 0)) > LEVEL) n++
  return n / a.length
}

export function createChange(): Change {
  const last = new Map<number, Thumb>()
  return {
    async changed(monitor, jpeg) {
      const next = await thumb(jpeg)
      const before = last.get(monitor)
      const same =
        before !== undefined &&
        before.width === next.width &&
        before.height === next.height &&
        changedShare(before.pixels, next.pixels) < THRESHOLD
      if (!same) last.set(monitor, next)
      return !same
    },
  }
}
