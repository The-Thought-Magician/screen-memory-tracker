'use server'

import { revalidatePath } from 'next/cache'
import { db } from '../../../server/clients.ts'
import { requireOwner } from '../../../server/owner.ts'
import { closePromise, type OwnerKind } from '../../../src/promises.ts'

async function close(id: string, kind: OwnerKind): Promise<void> {
  await requireOwner()
  await closePromise(db(), id, kind, crypto.randomUUID(), new Date())
  revalidatePath('/promises')
}

export async function finish(id: string): Promise<void> {
  await close(id, 'done')
}

export async function drop(id: string): Promise<void> {
  await close(id, 'dropped')
}
