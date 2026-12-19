import Link from 'next/link'
import type { ReactNode } from 'react'
import { TABS, type Tab } from '../../src/tabs.ts'

const ICONS: Record<Tab['name'], ReactNode> = {
  timeline: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  metrics: <path d="M5 20V10M12 20V4M19 20v-7" />,
  ask: <path d="M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7l-5 4v-4H6a2 2 0 0 1-2-2z" />,
  promises: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
}

export function TabBar({ current }: { current: Tab['name'] }) {
  return (
    <nav aria-label="Sections" className="tabbar">
      {TABS.map((tab) => (
        <Link
          key={tab.name}
          href={tab.href}
          className="tabbar-tab"
          aria-current={current === tab.name ? 'page' : undefined}
        >
          <svg
            className="tabbar-icon"
            viewBox="0 0 24 24"
            width="24"
            height="24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            {ICONS[tab.name]}
          </svg>
          <span className="tabbar-label">{tab.label}</span>
        </Link>
      ))}
    </nav>
  )
}
