import { verifySession } from './session.ts'

export type Verdict = 'allow' | 'login' | 'unauthorized'

export function isPublic(pathname: string): boolean {
  return pathname === '/login' || pathname === '/login/' || pathname.startsWith('/api/auth/')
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
