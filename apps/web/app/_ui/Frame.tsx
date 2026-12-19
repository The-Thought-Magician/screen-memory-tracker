'use client'

import { usePathname } from 'next/navigation'
import type { ReactNode } from 'react'
import { activeTab } from '../../src/tabs.ts'
import { TabBar } from './TabBar.tsx'
import { TopBar } from './TopBar.tsx'

export function Frame({ online, children }: { online: boolean; children: ReactNode }) {
  const tab = activeTab(usePathname())
  return (
    <div className="app">
      <TopBar title={tab.label} online={online} />
      <main className="panel-area">{children}</main>
      <TabBar current={tab.name} />
    </div>
  )
}
