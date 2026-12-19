import { type RegistrationResponseJSON, verifyRegistrationResponse } from '@simplewebauthn/server'
import { consumeSetupCode } from '@smt/db/setup'
import { NextResponse } from 'next/server'
import { db } from '../../../../../server/clients.ts'
import { clearChallenge, setSession } from '../../../../../server/cookies.ts'
import { env, relyingParty } from '../../../../../server/env.ts'
import { BadRequest, open, readBody } from '../../../../../server/route.ts'
import { saveCredential } from '../../../../../src/credentials.ts'
import { CHALLENGE_COOKIE, signSession, verifyChallenge } from '../../../../../src/session.ts'

export const POST = open(async (req) => {
  const { code, response } = await readBody(req)
  if (typeof code !== 'string' || typeof response !== 'object' || response === null) {
    throw new BadRequest('expected code and response')
  }
  const secret = env('SESSION_SECRET')
  const challenge = await verifyChallenge(
    req.cookies.get(CHALLENGE_COOKIE)?.value,
    secret,
    'register',
  )
  if (challenge === null) return NextResponse.json({ error: 'challenge expired' }, { status: 400 })

  const rp = relyingParty()
  const result = await verifyRegistrationResponse({
    response: response as RegistrationResponseJSON,
    expectedChallenge: challenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.id,
    requireUserVerification: true,
  })
  if (!result.verified) return NextResponse.json({ error: 'not verified' }, { status: 400 })
  if (!(await consumeSetupCode(db(), code))) {
    return NextResponse.json({ error: 'invalid or expired setup code' }, { status: 403 })
  }
  const { credential } = result.registrationInfo
  await saveCredential(db(), {
    id: credential.id,
    public_key: Buffer.from(credential.publicKey).toString('base64url'),
    counter: credential.counter,
    transports: credential.transports ?? [],
  })
  return clearChallenge(setSession(NextResponse.json({ ok: true }), await signSession(secret)))
})
