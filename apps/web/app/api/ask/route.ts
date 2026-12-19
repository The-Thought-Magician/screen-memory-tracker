import { isOnline, pushQuestion } from '@smt/relay'
import { NextResponse } from 'next/server'
import { db, relay } from '../../../server/clients.ts'
import { BadRequest, owned, readBody } from '../../../server/route.ts'
import { createQuestion, MAX_QUESTION_CHARS } from '../../../src/questions.ts'

export const POST = owned(async (req) => {
  const { text } = await readBody(req)
  const question = typeof text === 'string' ? text.trim() : ''
  if (question === '' || question.length > MAX_QUESTION_CHARS) {
    throw new BadRequest(`ask between 1 and ${MAX_QUESTION_CHARS} characters`)
  }
  if (!(await isOnline(relay()))) {
    return NextResponse.json(
      { error: 'Laptop offline: answers need the laptop awake' },
      { status: 503 },
    )
  }
  const id = crypto.randomUUID()
  const askedAt = new Date().toISOString()
  await createQuestion(db(), id, question, askedAt)
  await pushQuestion(relay(), { id, text: question, asked_at: askedAt })
  return NextResponse.json({ id })
})
