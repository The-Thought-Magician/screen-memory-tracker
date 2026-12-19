import { describe, expect, it } from 'vitest'
import { signChallenge, signSession, verifyChallenge, verifySession } from '../src/session.ts'

const secret = 'a'.repeat(32)
const other = 'b'.repeat(32)

describe('session', () => {
  it('verifies a token it signed', async () => {
    expect(await verifySession(await signSession(secret), secret)).toBe(true)
  })

  it('rejects a wrong secret, junk and a missing token', async () => {
    const token = await signSession(secret)
    expect(await verifySession(token, other)).toBe(false)
    expect(await verifySession('not.a.jwt', secret)).toBe(false)
    expect(await verifySession(undefined, secret)).toBe(false)
  })

  it('rejects a token past its 30 days and accepts one just inside', async () => {
    const day = 86_400_000
    const old = await signSession(secret, new Date(Date.now() - 31 * day))
    const recent = await signSession(secret, new Date(Date.now() - 29 * day))
    expect(await verifySession(old, secret)).toBe(false)
    expect(await verifySession(recent, secret)).toBe(true)
  })

  it('does not accept a challenge token as a session', async () => {
    const challenge = await signChallenge(secret, 'login', 'abc')
    expect(await verifySession(challenge, secret)).toBe(false)
  })
})

describe('challenge', () => {
  it('returns the challenge for the same purpose only', async () => {
    const token = await signChallenge(secret, 'register', 'abc')
    expect(await verifyChallenge(token, secret, 'register')).toBe('abc')
    expect(await verifyChallenge(token, secret, 'login')).toBeNull()
    expect(await verifyChallenge(token, other, 'register')).toBeNull()
    expect(await verifyChallenge(undefined, secret, 'register')).toBeNull()
  })

  it('expires after 5 minutes', async () => {
    const token = await signChallenge(secret, 'login', 'abc', new Date(Date.now() - 6 * 60_000))
    expect(await verifyChallenge(token, secret, 'login')).toBeNull()
  })

  it('rejects a session token used as a challenge', async () => {
    expect(await verifyChallenge(await signSession(secret), secret, 'login')).toBeNull()
  })
})
