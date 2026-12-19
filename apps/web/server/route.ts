import { type NextRequest, NextResponse } from 'next/server'
import { denyUnlessOwner } from './owner.ts'

export class BadRequest extends Error {}

export type Body = Record<string, unknown>

export async function readBody(req: NextRequest): Promise<Body> {
  const body: unknown = await req.json().catch(() => null)
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequest('expected a JSON object')
  }
  return body as Body
}

function wrap<C>(ownerOnly: boolean, fn: (req: NextRequest, ctx: C) => Promise<NextResponse>) {
  return async (req: NextRequest, ctx: C): Promise<NextResponse> => {
    try {
      if (ownerOnly) {
        const denied = await denyUnlessOwner()
        if (denied) return denied
      }
      return await fn(req, ctx)
    } catch (err) {
      if (err instanceof BadRequest)
        return NextResponse.json({ error: err.message }, { status: 400 })
      console.error(err)
      return NextResponse.json({ error: 'server error' }, { status: 500 })
    }
  }
}

export const open = <C = unknown>(fn: (req: NextRequest, ctx: C) => Promise<NextResponse>) =>
  wrap(false, fn)

export const owned = <C = unknown>(fn: (req: NextRequest, ctx: C) => Promise<NextResponse>) =>
  wrap(true, fn)
