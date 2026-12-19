import { verifySession } from './session.ts'

export type Verdict = 'allow' | 'login' | 'unauthorized'

const ASSETS = new Set([
  '/manifest.webmanifest',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
])

export function isPublic(pathname: string): boolean {
  return (
    pathname === '/login' ||
    pathname === '/login/' ||
    pathname.startsWith('/api/auth/') ||
    ASSETS.has(pathname)
  )
}

export async function guard(
  pathname: string,
  sessionToken: string | undefined,
  secret: string,
): Promise<Verdict> {
  if (isPublic(pathname)) return 'allow'
  if (await verifySession(sessionToken, secret)) return 'allow'
  return pathname === '/api' || pathname.startsWith('/api/') ? 'unauthorized' : 'login'
}
