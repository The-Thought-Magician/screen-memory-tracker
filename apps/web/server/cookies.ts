import type { NextResponse } from 'next/server'
import {
  CHALLENGE_COOKIE,
  CHALLENGE_MAX_AGE_SEC,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SEC,
} from '../src/session.ts'

const base = { httpOnly: true, secure: true, sameSite: 'strict' as const }

export function setSession(res: NextResponse, token: string): NextResponse {
  res.cookies.set(SESSION_COOKIE, token, { ...base, path: '/', maxAge: SESSION_MAX_AGE_SEC })
  return res
}

export function clearSession(res: NextResponse): NextResponse {
  res.cookies.set(SESSION_COOKIE, '', { ...base, path: '/', maxAge: 0 })
  return res
}

export function setChallenge(res: NextResponse, token: string): NextResponse {
  res.cookies.set(CHALLENGE_COOKIE, token, {
    ...base,
    path: '/api/auth',
    maxAge: CHALLENGE_MAX_AGE_SEC,
  })
  return res
}

export function clearChallenge(res: NextResponse): NextResponse {
  res.cookies.set(CHALLENGE_COOKIE, '', { ...base, path: '/api/auth', maxAge: 0 })
  return res
}
