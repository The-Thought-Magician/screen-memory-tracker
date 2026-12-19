export const TABS = [
  { name: 'timeline', href: '/', label: 'Timeline' },
  { name: 'metrics', href: '/metrics', label: 'Metrics' },
  { name: 'ask', href: '/ask', label: 'Ask' },
  { name: 'promises', href: '/promises', label: 'Promises' },
] as const

export type Tab = (typeof TABS)[number]

export function activeTab(path: string): Tab {
  const [home, ...rest] = TABS
  return rest.find((t) => path === t.href || path.startsWith(`${t.href}/`)) ?? home
}
