import { jwtVerify, SignJWT } from 'jose'

export const SESSION_COOKIE = 'smt_session'
export const CHALLENGE_COOKIE = 'smt_challenge'
export const SESSION_MAX_AGE_SEC = 30 * 24 * 60 * 60
export const CHALLENGE_MAX_AGE_SEC = 5 * 60

export type Purpose = 'register' | 'login'

const encode = (secret: string) => new TextEncoder().encode(secret)

function sign(
  secret: string,
  audience: string,
  ttlSec: number,
  claims: Record<string, string>,
  now: Date,
): Promise<string> {
  const iat = Math.floor(now.getTime() / 1000)
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience(audience)
    .setIssuedAt(iat)
    .setExpirationTime(iat + ttlSec)
    .sign(encode(secret))
}

function verify(token: string | undefined, secret: string, audience: string) {
  if (!token) return Promise.resolve(null)
  return jwtVerify(token, encode(secret), { algorithms: ['HS256'], audience }).then(
    (r) => r.payload,
    () => null,
  )
}

export function signSession(secret: string, now = new Date()): Promise<string> {
  return sign(secret, 'session', SESSION_MAX_AGE_SEC, {}, now)
}

export async function verifySession(token: string | undefined, secret: string): Promise<boolean> {
  return (await verify(token, secret, 'session')) !== null
}

export function signChallenge(
  secret: string,
  purpose: Purpose,
  challenge: string,
  now = new Date(),
): Promise<string> {
  return sign(secret, `challenge:${purpose}`, CHALLENGE_MAX_AGE_SEC, { challenge }, now)
}

export async function verifyChallenge(
  token: string | undefined,
  secret: string,
  purpose: Purpose,
): Promise<string | null> {
  const payload = await verify(token, secret, `challenge:${purpose}`)
  return typeof payload?.challenge === 'string' ? payload.challenge : null
}
