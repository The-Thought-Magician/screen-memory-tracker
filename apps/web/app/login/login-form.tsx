'use client'

import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { useState } from 'react'
import styles from './login.module.css'

async function post(path: string, body: object): Promise<Response> {
  return fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function signIn(): Promise<string | null> {
  const opts = await post('/api/auth/login/options', {})
  if (opts.status === 409) return 'No passkey yet: register one with a setup code.'
  if (!opts.ok) return 'Could not start sign-in.'
  const response = await startAuthentication({ optionsJSON: await opts.json() })
  const verified = await post('/api/auth/login/verify', { response })
  return verified.ok ? null : 'Sign-in failed.'
}

async function register(code: string): Promise<string | null> {
  const opts = await post('/api/auth/register/options', { code })
  if (opts.status === 403) return 'That setup code is wrong or expired.'
  if (!opts.ok) return 'Could not start registration.'
  const response = await startRegistration({ optionsJSON: await opts.json() })
  const verified = await post('/api/auth/register/verify', { code, response })
  if (verified.status === 403) return 'That setup code is wrong or expired.'
  return verified.ok ? null : 'Registration failed.'
}

export function LoginForm() {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  async function run(action: () => Promise<string | null>) {
    setBusy(true)
    setMessage(null)
    const problem = await action().catch(() => 'The passkey step was cancelled or failed.')
    if (problem === null) window.location.assign('/')
    else {
      setMessage(problem)
      setBusy(false)
    }
  }

  return (
    <div className={styles.box}>
      <button type="button" disabled={busy} onClick={() => run(signIn)}>
        Sign in with passkey
      </button>
      <form
        className={styles.register}
        onSubmit={(e) => {
          e.preventDefault()
          run(() => register(code))
        }}
      >
        <label htmlFor="code">Setup code from the laptop</label>
        <input
          id="code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          autoComplete="off"
          maxLength={8}
          required
        />
        <button type="submit" disabled={busy || code.trim().length !== 8}>
          Register a passkey
        </button>
      </form>
      {message && <p className={styles.error}>{message}</p>}
    </div>
  )
}
