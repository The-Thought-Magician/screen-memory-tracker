import { NextRequest } from 'next/server'
import { beforeAll, describe, expect, it } from 'vitest'
import { guard, isPublic } from '../src/access.ts'
import { buildCsp } from '../src/csp.ts'
import { SESSION_COOKIE, signSession } from '../src/session.ts'

const secret = 'c'.repeat(32)

describe('isPublic', () => {
  it('allows only the login page and auth endpoints', () => {
    expect(isPublic('/login')).toBe(true)
    expect(isPublic('/login/')).toBe(true)
    expect(isPublic('/api/auth/login/options')).toBe(true)
    expect(isPublic('/api/auth/register/verify')).toBe(true)
    expect(isPublic('/loginx')).toBe(false)
    expect(isPublic('/api/authx')).toBe(false)
    expect(isPublic('/api/ask')).toBe(false)
    expect(isPublic('/')).toBe(false)
  })

  it('serves the install manifest and icons without a session', () => {
    expect(isPublic('/manifest.webmanifest')).toBe(true)
    expect(isPublic('/icon-512.png')).toBe(true)
    expect(isPublic('/apple-touch-icon.png')).toBe(true)
    expect(isPublic('/icon-1024.png')).toBe(false)
  })
})

describe('guard', () => {
  it('lets a valid session through everywhere', async () => {
    const token = await signSession(secret)
    expect(await guard('/', token, secret)).toBe('allow')
    expect(await guard('/api/ask', token, secret)).toBe('allow')
  })

  it('redirects pages to login and answers 401 for the API without a session', async () => {
    expect(await guard('/', undefined, secret)).toBe('login')
    expect(await guard('/metrics', 'junk', secret)).toBe('login')
    expect(await guard('/api/ask/abc', undefined, secret)).toBe('unauthorized')
    expect(await guard('/api', undefined, secret)).toBe('unauthorized')
    expect(await guard('/api/thumb/f1', 'junk', secret)).toBe('unauthorized')
  })

  it('lets the login page and auth endpoints through without a session', async () => {
    expect(await guard('/login', undefined, secret)).toBe('allow')
    expect(await guard('/api/auth/login/options', undefined, secret)).toBe('allow')
  })
})

describe('buildCsp', () => {
  it('is self-only with the nonce and no framing', () => {
    const csp = buildCsp('N0NCE', { dev: false, https: true })
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("script-src 'self' 'nonce-N0NCE' 'strict-dynamic'")
    expect(csp).toContain("img-src 'self' data:")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain('upgrade-insecure-requests')
    expect(csp).not.toContain('unsafe-eval')
    expect(csp).not.toContain('unsafe-inline')
    expect(csp).not.toMatch(/https?:\/\//)
  })

  it('allows eval in development only and skips the upgrade over plain http', () => {
    const csp = buildCsp('N', { dev: true, https: false })
    expect(csp).toContain("'unsafe-eval'")
    expect(csp).not.toContain('upgrade-insecure-requests')
  })
})

describe('proxy', () => {
  let proxy: (req: NextRequest) => Promise<Response>

  beforeAll(async () => {
    process.env.SESSION_SECRET = secret
    process.env.APP_ORIGIN = 'https://memory.example'
    ;({ proxy } = await import('../proxy.ts'))
  })

  const request = (path: string, token?: string) =>
    new NextRequest(`https://memory.example${path}`, {
      headers: token ? { cookie: `${SESSION_COOKIE}=${token}` } : {},
    })

  it('redirects a page request without a session to /login', async () => {
    const res = await proxy(request('/metrics'))
    expect(res.status).toBe(307)
    expect(new URL(res.headers.get('location') ?? '').pathname).toBe('/login')
  })

  it('answers 401 JSON for an API request without a session', async () => {
    const res = await proxy(request('/api/ask/x'))
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ error: 'unauthorized' })
  })

  it('passes a signed-in request and sets a CSP with a fresh nonce', async () => {
    const token = await signSession(secret)
    const a = await proxy(request('/', token))
    const b = await proxy(request('/', token))
    expect(a.status).toBe(200)
    const csp = a.headers.get('content-security-policy') ?? ''
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).not.toBe(b.headers.get('content-security-policy'))
  })

  it('sets the CSP on the public login page too', async () => {
    const res = await proxy(request('/login'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'")
  })
})
