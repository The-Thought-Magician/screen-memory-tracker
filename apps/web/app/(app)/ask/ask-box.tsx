'use client'

import { useEffect, useRef, useState } from 'react'
import type { AnswerView } from '../../../src/questions.ts'
import { WaitingBanner } from '../../_ui/WaitingBanner.tsx'

const POLL_MS = 1500
const GIVE_UP_MS = 120_000
const OFFLINE = 'Laptop offline: answers need the laptop awake'

type State =
  | { name: 'idle' }
  | { name: 'working' }
  | { name: 'done'; answer: AnswerView }
  | { name: 'failed'; message: string; offline?: true }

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
  if (res.status === 503) return { name: 'failed', message: OFFLINE, offline: true }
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
    <>
      <form onSubmit={submit} className="stack">
        <div className="field">
          <label htmlFor="question" className="group-title">
            Question
          </label>
          <textarea
            id="question"
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={2000}
            placeholder="What did I do on Tuesday afternoon?"
            required
          />
        </div>
        <button
          type="submit"
          className="btn primary"
          disabled={state.name === 'working' || text.trim() === ''}
        >
          {state.name === 'working' ? 'Waiting for the laptop...' : 'Ask'}
        </button>
      </form>
      {state.name === 'failed' &&
        (state.offline ? (
          <WaitingBanner text={state.message} />
        ) : (
          <p className="error-text" role="alert">
            {state.message}
          </p>
        ))}
      {state.name === 'done' && (
        <>
          <section className="group">
            <h2 className="group-title">Answer</h2>
            <div className="list">
              <p className="list-pad answer-text">{state.answer.text}</p>
            </div>
          </section>
          {state.answer.cited.length > 0 && (
            <section className="group">
              <h2 className="group-title">Cited</h2>
              <ul className="list">
                {state.answer.cited.map((c) => (
                  <li key={c.id}>
                    {c.day ? (
                      <a
                        className="list-row"
                        href={`/?day=${c.day}&at=${encodeURIComponent(c.ts)}#at`}
                      >
                        <span className="list-label">{`${c.kind} ${c.id}`}</span>
                        <span className="list-chevron" aria-hidden="true">
                          ›
                        </span>
                      </a>
                    ) : (
                      <span className="list-row">
                        <span className="list-label">{`${c.kind} ${c.id}`}</span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </>
  )
}
