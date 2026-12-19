import { createHash } from 'node:crypto'
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Frame } from '@smt/db'
import sharp from 'sharp'

const DAY_MS = 86_400_000

export type Shot = {
  id: string
  tick_id: string
  ts: Date
  monitor: number
  focused: boolean
  jpeg: Buffer
}

const pad = (n: number, size = 2) => String(n).padStart(size, '0')

export async function saveShot(dataDir: string, shot: Shot): Promise<Frame> {
  const { ts } = shot
  const day = `${pad(ts.getUTCFullYear(), 4)}/${pad(ts.getUTCMonth() + 1)}/${pad(ts.getUTCDate())}`
  const clock = `${pad(ts.getUTCHours())}${pad(ts.getUTCMinutes())}${pad(ts.getUTCSeconds())}`
  const path = `shots/${day}/${clock}-m${shot.monitor}.webp`
  const { data, info } = await sharp(shot.jpeg)
    .webp({ quality: 80 })
    .toBuffer({ resolveWithObject: true })
  await mkdir(join(dataDir, 'shots', day), { recursive: true })
  await writeFile(join(dataDir, path), data)
  return {
    id: shot.id,
    tick_id: shot.tick_id,
    ts: ts.toISOString(),
    monitor: shot.monitor,
    focused: shot.focused,
    width: info.width,
    height: info.height,
    path,
    sha1: createHash('sha1').update(data).digest('hex'),
  }
}

async function folders(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => [])
  return entries.filter((e) => e.isDirectory() && /^\d+$/.test(e.name)).map((e) => e.name)
}

// Deletes day folders older than `days` days before `now` (UTC) and the month and year folders left empty.
export async function prune(dataDir: string, now: Date, days = 30): Promise<number> {
  const root = join(dataDir, 'shots')
  const cutoff = Math.floor((now.getTime() - days * DAY_MS) / DAY_MS) * DAY_MS
  let removed = 0
  for (const year of await folders(root)) {
    for (const month of await folders(join(root, year))) {
      const monthDir = join(root, year, month)
      for (const day of await folders(monthDir)) {
        if (Date.UTC(Number(year), Number(month) - 1, Number(day)) >= cutoff) continue
        await rm(join(monthDir, day), { recursive: true })
        removed += 1
      }
      if ((await readdir(monthDir)).length === 0) await rm(monthDir, { recursive: true })
    }
    if ((await readdir(join(root, year))).length === 0)
      await rm(join(root, year), { recursive: true })
  }
  return removed
}
