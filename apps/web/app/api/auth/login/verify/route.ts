import {
  type AuthenticationResponseJSON,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server'
import { NextResponse } from 'next/server'
import { db } from '../../../../../server/clients.ts'
import { clearChallenge, setSession } from '../../../../../server/cookies.ts'
import { env, relyingParty } from '../../../../../server/env.ts'
import { BadRequest, open, readBody } from '../../../../../server/route.ts'
import { findCredential, saveCounter } from '../../../../../src/credentials.ts'
import { CHALLENGE_COOKIE, signSession, verifyChallenge } from '../../../../../src/session.ts'

export const POST = open(async (req) => {
  const { response } = await readBody(req)
  if (typeof response !== 'object' || response === null) throw new BadRequest('expected response')
  const login = response as AuthenticationResponseJSON
  const secret = env('SESSION_SECRET')
  const challenge = await verifyChallenge(req.cookies.get(CHALLENGE_COOKIE)?.value, secret, 'login')
  const stored = typeof login.id === 'string' ? await findCredential(db(), login.id) : null
  if (challenge === null || stored === null) {
    return NextResponse.json({ error: 'sign-in failed' }, { status: 401 })
  }
  const rp = relyingParty()
  const result = await verifyAuthenticationResponse({
    response: login,
    expectedChallenge: challenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.id,
    requireUserVerification: true,
    credential: {
      id: stored.id,
      publicKey: new Uint8Array(Buffer.from(stored.public_key, 'base64url')),
      counter: stored.counter,
      transports: stored.transports,
    },
  })
  if (!result.verified) return NextResponse.json({ error: 'sign-in failed' }, { status: 401 })
  await saveCounter(db(), stored.id, result.authenticationInfo.newCounter)
  return clearChallenge(setSession(NextResponse.json({ ok: true }), await signSession(secret)))
})
