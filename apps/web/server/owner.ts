import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { NextResponse } from 'next/server'
import { SESSION_COOKIE, verifySession } from '../src/session.ts'
import { env } from './env.ts'

async function signedIn(): Promise<boolean> {
  const jar = await cookies()
  return verifySession(jar.get(SESSION_COOKIE)?.value, env('SESSION_SECRET'))
}

export async function requireOwner(): Promise<void> {
  if (!(await signedIn())) redirect('/login')
}

export async function denyUnlessOwner(): Promise<NextResponse | null> {
  return (await signedIn()) ? null : NextResponse.json({ error: 'unauthorized' }, { status: 401 })
}
