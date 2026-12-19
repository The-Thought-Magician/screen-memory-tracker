import { isOnline } from '@smt/relay'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { relay } from '../../server/clients.ts'
import { requireOwner } from '../../server/owner.ts'
import styles from './shell.module.css'

export default async function AppLayout({ children }: { children: ReactNode }) {
  await requireOwner()
  const online = await isOnline(relay()).catch(() => false)
  return (
    <>
      <header className={styles.header}>
        <nav className={styles.nav}>
          <Link href="/">Timeline</Link>
          <Link href="/metrics">Metrics</Link>
          <Link href="/ask">Ask</Link>
          <Link href="/promises">Promises</Link>
        </nav>
        <span className={online ? styles.online : styles.offline}>
          {online ? 'Laptop online' : 'Laptop offline'}
        </span>
        <form method="post" action="/api/auth/logout">
          <button type="submit" className={styles.out}>
            Sign out
          </button>
        </form>
      </header>
      <main className={styles.main}>{children}</main>
    </>
  )
}
