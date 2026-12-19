'use client'

import { useState } from 'react'
import styles from './thumb.module.css'

const POLL_MS = 1000
const WAIT_MS = 15_000
const OFFLINE = 'Laptop offline: no screenshot'

type Phase =
  { name: 'idle' } | { name: 'waiting' } | { name: 'shown'; src: string } | { name: 'offline' }

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function fetchThumb(frameId: string): Promise<string | null> {
  const url = `/api/thumb/${encodeURIComponent(frameId)}`
  const asked = await fetch(url, { method: 'POST' })
  if (!asked.ok) return null
  for (const start = Date.now(); Date.now() - start < WAIT_MS; ) {
    await pause(POLL_MS)
    const res = await fetch(url)
    if (res.status === 200) {
      const body: { jpeg_base64: string } = await res.json()
      return `data:image/jpeg;base64,${body.jpeg_base64}`
    }
    if (res.status !== 202) return null
  }
  return null
}

export function Thumb({ frameId }: { frameId: string }) {
  const [phase, setPhase] = useState<Phase>({ name: 'idle' })

  async function show() {
    setPhase({ name: 'waiting' })
    const src = await fetchThumb(frameId).catch(() => null)
    setPhase(src ? { name: 'shown', src } : { name: 'offline' })
  }

  if (phase.name === 'shown') {
    // biome-ignore lint/performance/noImgElement: a data: URL has nothing for next/image to optimise
    return <img className={styles.img} src={phase.src} alt="Screenshot of the first frame" />
  }
  if (phase.name === 'offline') return <p className={styles.note}>{OFFLINE}</p>
  return (
    <button type="button" onClick={show} disabled={phase.name === 'waiting'}>
      {phase.name === 'waiting' ? 'Asking the laptop...' : 'Show screenshot'}
    </button>
  )
}
