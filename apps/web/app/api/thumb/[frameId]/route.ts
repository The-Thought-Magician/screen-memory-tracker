import { getThumb, isOnline, requestThumb } from '@smt/relay'
import { NextResponse } from 'next/server'
import { relay } from '../../../../server/clients.ts'
import { BadRequest, owned } from '../../../../server/route.ts'

type Ctx = { params: Promise<{ frameId: string }> }

const FRAME_ID = /^[\w.:-]{1,100}$/

async function frameOf(ctx: Ctx): Promise<string> {
  const { frameId } = await ctx.params
  if (!FRAME_ID.test(frameId)) throw new BadRequest('bad frame id')
  return frameId
}

export const POST = owned(async (_req, ctx: Ctx) => {
  const frameId = await frameOf(ctx)
  if (!(await isOnline(relay()))) {
    return NextResponse.json({ error: 'Laptop offline' }, { status: 503 })
  }
  await requestThumb(relay(), frameId)
  return NextResponse.json({ requested: true }, { status: 202 })
})

export const GET = owned(async (_req, ctx: Ctx) => {
  const jpeg = await getThumb(relay(), await frameOf(ctx))
  return jpeg === null
    ? NextResponse.json({ pending: true }, { status: 202 })
    : NextResponse.json({ jpeg_base64: jpeg })
})
