import { type NextRequest, NextResponse } from 'next/server'
import { guard } from './src/access.ts'
import { buildCsp } from './src/csp.ts'
import { SESSION_COOKIE } from './src/session.ts'

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const secret = process.env.SESSION_SECRET ?? ''
  const verdict = await guard(
    request.nextUrl.pathname,
    request.cookies.get(SESSION_COOKIE)?.value,
    secret,
  )
  if (verdict === 'unauthorized') {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }
  if (verdict === 'login') return NextResponse.redirect(new URL('/login', request.url))

  const nonce = Buffer.from(crypto.randomUUID()).toString('base64')
  const csp = buildCsp(nonce, {
    dev: process.env.NODE_ENV === 'development',
    https: process.env.APP_ORIGIN?.startsWith('https:') ?? false,
  })
  const headers = new Headers(request.headers)
  headers.set('Content-Security-Policy', csp)
  const response = NextResponse.next({ request: { headers } })
  response.headers.set('Content-Security-Policy', csp)
  return response
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
