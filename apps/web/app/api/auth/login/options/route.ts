import { generateAuthenticationOptions } from '@simplewebauthn/server'
import { NextResponse } from 'next/server'
import { db } from '../../../../../server/clients.ts'
import { setChallenge } from '../../../../../server/cookies.ts'
import { env, relyingParty } from '../../../../../server/env.ts'
import { open } from '../../../../../server/route.ts'
import { listCredentials } from '../../../../../src/credentials.ts'
import { signChallenge } from '../../../../../src/session.ts'

export const POST = open(async () => {
  const credentials = await listCredentials(db())
  if (credentials.length === 0) {
    return NextResponse.json({ error: 'no passkey registered' }, { status: 409 })
  }
  const options = await generateAuthenticationOptions({
    rpID: relyingParty().id,
    allowCredentials: credentials.map((c) => ({ id: c.id, transports: c.transports })),
    userVerification: 'required',
  })
  const token = await signChallenge(env('SESSION_SECRET'), 'login', options.challenge)
  return setChallenge(NextResponse.json(options), token)
})
