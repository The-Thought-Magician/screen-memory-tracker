import { getAnswer } from '@smt/relay'
import { NextResponse } from 'next/server'
import { db, relay } from '../../../../server/clients.ts'
import { owned } from '../../../../server/route.ts'
import { answerView, questionExists, storedAnswer } from '../../../../src/questions.ts'

export const GET = owned(async (_req, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params
  const answer = (await getAnswer(relay(), id)) ?? (await storedAnswer(db(), id))
  if (answer) return NextResponse.json(answerView(answer))
  if (!(await questionExists(db(), id))) {
    return NextResponse.json({ error: 'unknown question' }, { status: 404 })
  }
  return NextResponse.json(answerView({ status: 'working', text: '', cited: [], error: null }))
})
