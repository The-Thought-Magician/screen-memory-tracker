import { isOnline } from '@smt/relay'
import type { ReactNode } from 'react'
import { relay } from '../../server/clients.ts'
import { requireOwner } from '../../server/owner.ts'
import { Frame } from '../_ui/Frame.tsx'

export default async function AppLayout({ children }: { children: ReactNode }) {
  await requireOwner()
  const online = await isOnline(relay()).catch(() => false)
  return <Frame online={online}>{children}</Frame>
}
