import { generateRegistrationOptions } from '@simplewebauthn/server'
import { checkSetupCode } from '@smt/db/setup'
import { NextResponse } from 'next/server'
import { db } from '../../../../../server/clients.ts'
import { setChallenge } from '../../../../../server/cookies.ts'
import { env, relyingParty } from '../../../../../server/env.ts'
import { open, readBody } from '../../../../../server/route.ts'
import { listCredentials } from '../../../../../src/credentials.ts'
import { signChallenge } from '../../../../../src/session.ts'

export const POST = open(async (req) => {
  const { code } = await readBody(req)
  if (typeof code !== 'string' || !(await checkSetupCode(db(), code))) {
    return NextResponse.json({ error: 'invalid or expired setup code' }, { status: 403 })
  }
  const rp = relyingParty()
  const existing = await listCredentials(db())
  const options = await generateRegistrationOptions({
    rpName: rp.name,
    rpID: rp.id,
    userName: 'owner',
    userID: new TextEncoder().encode('owner'),
    excludeCredentials: existing.map((c) => ({ id: c.id, transports: c.transports })),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
  })
  const token = await signChallenge(env('SESSION_SECRET'), 'register', options.challenge)
  return setChallenge(NextResponse.json(options), token)
})
