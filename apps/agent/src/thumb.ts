import { readFile } from 'node:fs/promises'
import sharp from 'sharp'

const START_WIDTH = 1280
const MIN_WIDTH = 240
const QUALITIES = [80, 65, 50, 40]
const SHRINK = 0.75

// Re-encodes a stored WebP frame as a JPEG of at most maxBytes, lowering quality, then width.
export async function encodeThumb(file: string, maxBytes: number): Promise<Buffer> {
  const source = await readFile(file)
  for (let width = START_WIDTH; width >= MIN_WIDTH; width = Math.floor(width * SHRINK)) {
    for (const quality of QUALITIES) {
      const jpeg = await sharp(source)
        .resize({ width, withoutEnlargement: true })
        .jpeg({ quality })
        .toBuffer()
      if (jpeg.length <= maxBytes) return jpeg
    }
  }
  throw new RangeError(`cannot fit ${file} in ${maxBytes} bytes`)
}
