import { NextResponse } from 'next/server'
import { clearSession } from '../../../../server/cookies.ts'
import { open } from '../../../../server/route.ts'

export const POST = open(async (req) =>
  clearSession(NextResponse.redirect(new URL('/login', req.url), 303)),
)
