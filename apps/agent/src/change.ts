import sharp from 'sharp'

const WIDTH = 320
const THRESHOLD = 0.05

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

export function meanDiff(a: Buffer, b: Buffer): number {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += Math.abs((a[i] ?? 0) - (b[i] ?? 0))
  return sum / a.length / 255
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
        meanDiff(before.pixels, next.pixels) < THRESHOLD
      if (!same) last.set(monitor, next)
      return !same
    },
  }
}
