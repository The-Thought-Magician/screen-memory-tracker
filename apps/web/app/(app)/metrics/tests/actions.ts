'use server'

import { revalidatePath } from 'next/cache'
import { db } from '../../../../server/clients.ts'
import { requireOwner } from '../../../../server/owner.ts'
import { type Review, review } from '../../../../src/evals.ts'

async function decide(id: string, status: Review): Promise<void> {
  await requireOwner()
  await review(db(), id, status)
  revalidatePath('/metrics/tests')
}

export async function accept(id: string): Promise<void> {
  await decide(id, 'accepted')
}

export async function reject(id: string): Promise<void> {
  await decide(id, 'rejected')
}
