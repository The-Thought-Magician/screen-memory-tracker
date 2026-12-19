'use client'

import { useRef, useState } from 'react'
import { BottomSheet } from '../_ui/BottomSheet.tsx'
import { EmptyState } from '../_ui/EmptyState.tsx'

const POLL_MS = 1000
const WAIT_MS = 15_000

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
  const run = useRef(0)

  async function show() {
    const mine = ++run.current
    setPhase({ name: 'waiting' })
    const src = await fetchThumb(frameId).catch(() => null)
    if (mine === run.current) setPhase(src ? { name: 'shown', src } : { name: 'offline' })
  }

  function close() {
    run.current++
    setPhase({ name: 'idle' })
  }

  return (
    <>
      <button type="button" className="list-row action" onClick={show}>
        Show screenshot
      </button>
      {phase.name !== 'idle' && (
        <BottomSheet title="Screenshot" onClose={close}>
          {phase.name === 'waiting' && <p role="status">Asking the laptop...</p>}
          {phase.name === 'shown' && (
            // biome-ignore lint/performance/noImgElement: a data: URL has nothing for next/image to optimise
            <img className="sheet-img" src={phase.src} alt="Screenshot of the first frame" />
          )}
          {phase.name === 'offline' && (
            <EmptyState
              why="Laptop offline: no screenshot"
              next="Try again when the laptop is awake."
            />
          )}
          <button type="button" className="btn" onClick={close}>
            Close
          </button>
        </BottomSheet>
      )}
    </>
  )
}
