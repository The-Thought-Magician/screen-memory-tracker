'use client'

import { useEffect, useRef, useState } from 'react'
import type { AnswerView } from '../../../src/questions.ts'
import styles from './ask.module.css'

const POLL_MS = 1500
const GIVE_UP_MS = 120_000
const OFFLINE = 'Laptop offline: answers need the laptop awake'

type State =
  | { name: 'idle' }
  | { name: 'working' }
  | { name: 'done'; answer: AnswerView }
  | { name: 'failed'; message: string }

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function poll(id: string, signal: AbortSignal): Promise<State> {
  for (const start = Date.now(); Date.now() - start < GIVE_UP_MS; ) {
    await pause(POLL_MS)
    if (signal.aborted) return { name: 'idle' }
    const res = await fetch(`/api/ask/${encodeURIComponent(id)}`, { signal })
    if (!res.ok) return { name: 'failed', message: 'Could not read the answer.' }
    const answer: AnswerView = await res.json()
    if (answer.status === 'done') return { name: 'done', answer }
    if (answer.status === 'error') {
      return { name: 'failed', message: answer.error ?? 'The laptop could not answer.' }
    }
  }
  return {
    name: 'failed',
    message: 'No answer after 2 minutes. The laptop may have gone to sleep.',
  }
}

async function ask(text: string, signal: AbortSignal): Promise<State> {
  const res = await fetch('/api/ask', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
    signal,
  })
  if (res.status === 503) return { name: 'failed', message: OFFLINE }
  if (!res.ok) return { name: 'failed', message: 'Could not send the question.' }
  const body: { id: string } = await res.json()
  return poll(body.id, signal)
}

export function AskBox() {
  const [text, setText] = useState('')
  const [state, setState] = useState<State>({ name: 'idle' })
  const abort = useRef<AbortController | null>(null)

  useEffect(() => () => abort.current?.abort(), [])

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    abort.current?.abort()
    abort.current = new AbortController()
    setState({ name: 'working' })
    const next = await ask(text, abort.current.signal).catch(
      (): State => ({ name: 'failed', message: 'Network error.' }),
    )
    setState(next)
  }

  return (
    <div>
      <form onSubmit={submit} className={styles.form}>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={3}
          maxLength={2000}
          placeholder="What did I do on Tuesday afternoon?"
          required
        />
        <button type="submit" disabled={state.name === 'working' || text.trim() === ''}>
          {state.name === 'working' ? 'Waiting for the laptop...' : 'Ask'}
        </button>
      </form>
      {state.name === 'failed' && <p className={styles.error}>{state.message}</p>}
      {state.name === 'done' && (
        <section className={styles.answer}>
          <p className={styles.text}>{state.answer.text}</p>
          {state.answer.cited.length > 0 && (
            <p className={styles.cited}>
              Cited:{' '}
              {state.answer.cited.map((c) =>
                c.day ? (
                  <a
                    key={c.id}
                    href={`/?day=${c.day}&at=${encodeURIComponent(c.ts)}#at`}
                  >{`${c.kind} ${c.id}`}</a>
                ) : (
                  <span key={c.id}>{`${c.kind} ${c.id}`}</span>
                ),
              )}
            </p>
          )}
        </section>
      )}
    </div>
  )
}
